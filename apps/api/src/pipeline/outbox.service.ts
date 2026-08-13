// The outbox: intake's durable "publish this" record, and the relay that
// drains it. 02-data-plane.md §Kafka pipeline.
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Pool } from "pg";
import { PG_POOL } from "../db.ts";
import type { EventInput } from "../ingest/events.service.ts";
import { stripBodies } from "../ingest/hook-reduce.ts";
import { KafkaProducer } from "./kafka.producer.ts";
import { TOPIC_EVENTS } from "./transport.ts";

/** One relay pass claims at most this many rows — a bounded transaction and a
 * bounded produce batch, so a large backlog drains in steady steps. */
const RELAY_BATCH = 200;

interface OutboxRow {
  id: string;
  topic: string;
  msg_key: string;
  payload: EventInput;
  created_at: Date;
}

@Injectable()
export class OutboxService {
  private readonly log = new Logger(OutboxService.name);

  private readonly topic: string;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly producer: KafkaProducer,
    @Optional() config?: ConfigService,
  ) {
    this.topic = config?.get<string>("KAFKA_TOPIC_EVENTS") ?? TOPIC_EVENTS;
  }

  /**
   * The intake write. One statement, so atomicity is free — and that is the
   * point of the pattern rather than a shortcut around it: intake's only
   * durable effect IS the publish intent, and a second intake write would join
   * this transaction without any new machinery.
   *
   * @returns true when this insertId was already accepted (deduped at receipt).
   */
  async enqueue(event: EventInput): Promise<boolean> {
    // Bodies are stripped HERE, before the row exists: the outbox is Postgres,
    // and "prompt text never reaches Postgres" has no exception for a table we
    // think of as a buffer. Secret redaction is the scrubber's — it inspects
    // what it receives, and its counter is the proof the inspection ran.
    const stored: EventInput = { ...event, payload: stripBodies(event.payload) };
    const result = await this.pool.query(
      `insert into outbox (insert_id, topic, msg_key, payload)
       values ($1, $2, $3, $4::jsonb)
       on conflict (insert_id) do nothing
       returning id`,
      [stored.insertId, this.topic, messageKey(stored), JSON.stringify(stored)],
    );
    return result.rowCount === 0;
  }

  /**
   * Publish the unpublished tail. Ordering is by id and the claim is a
   * `published_at is null` flag, NOT a high-water mark: ids are handed out
   * before commit, so a slow transaction can commit id 7 after id 9 is already
   * published, and a watermark would step straight over it. The flag cannot
   * skip a row, only re-publish one.
   *
   * @returns how many rows were marked published.
   */
  async relay(): Promise<number> {
    const client = await this.pool.connect();
    let claimed: OutboxRow[] = [];
    try {
      await client.query("begin");
      // `for update skip locked` is what makes a second relay process safe:
      // it takes the next unclaimed rows instead of blocking or double-sending.
      const rows = await client.query<OutboxRow>(
        `select id, topic, msg_key, payload, created_at
           from outbox
          where published_at is null
          order by id
          limit $1
          for update skip locked`,
        [RELAY_BATCH],
      );
      claimed = rows.rows;
      if (claimed.length === 0) {
        await client.query("commit");
        return 0;
      }

      const byTopic = new Map<string, OutboxRow[]>();
      for (const row of claimed) {
        const group = byTopic.get(row.topic) ?? [];
        group.push(row);
        byTopic.set(row.topic, group);
      }
      for (const [topic, group] of byTopic) {
        await this.producer.publish(
          topic,
          group.map((row) => ({
            key: row.msg_key,
            value: JSON.stringify(row.payload),
            headers: {
              insert_id: row.payload.insertId,
              outbox_id: String(row.id),
              // When the API accepted the event. The consumer is the only
              // process present at the END of the journey, so it is the only
              // one that can measure the whole of it — but it needs this.
              received_at: String(row.created_at.getTime()),
            },
          })),
        );
      }

      // The payload is cleared as it is published: Kafka now holds the event
      // (and Console can show it), while this table keeps only what it is for
      // — the insert_id that makes a redelivered receipt dedupe. A published
      // row is therefore not a second, un-inspected copy of the data.
      await client.query(
        `update outbox
            set published_at = now(), payload = '{}'::jsonb, last_error = null
          where id = any($1::bigint[])`,
        [claimed.map((row) => row.id)],
      );
      await client.query("commit");
      return claimed.length;
    } catch (e) {
      await client.query("rollback").catch(() => undefined);
      const failure = describeFailure(e);
      if (claimed.length > 0) await this.recordFailure(claimed, failure);
      throw failure;
    } finally {
      client.release();
    }
  }

  /** Attempts/last_error live outside the rolled-back transaction — the whole
   * point is to survive the rollback and show up in a `select * from outbox`. */
  private async recordFailure(rows: OutboxRow[], error: Error): Promise<void> {
    try {
      await this.pool.query(
        `update outbox set attempts = attempts + 1, last_error = $2 where id = any($1::bigint[])`,
        [rows.map((r) => r.id), error.message.slice(0, 500)],
      );
    } catch (e) {
      this.log.warn(`could not record outbox failure: ${(e as Error).message}`);
    }
  }

  /** Unpublished row count — the broker-down drill asserts on this. */
  async depth(): Promise<number> {
    const result = await this.pool.query<{ n: string }>(
      "select count(*)::text as n from outbox where published_at is null",
    );
    return Number(result.rows[0]?.n ?? 0);
  }
}

/**
 * Kafka's only ordering guarantee is per-partition, and the key picks the
 * partition — so the key must be the entity whose events must stay in order:
 * the session. Events with no session (generic /events posts) key on their own
 * insertId, which spreads them evenly and orders nothing, which is correct:
 * they have no sibling to be ordered against.
 */
export function messageKey(event: EventInput): string {
  const sessionId = event.payload["session_id"];
  return typeof sessionId === "string" && sessionId !== "" ? sessionId : event.insertId;
}

/**
 * Guarantees the thrown error carries a READABLE message.
 *
 * librdkafka surfaces some failures as objects whose `message` is empty and
 * whose detail lives in `code`/`errno`/`origin` — BullMQ then stores a blank
 * `failedReason`, and the failed queue (the first place an operator looks,
 * and what `bullmq_jobs_failed` points them to) says only that something
 * failed. A drill that classifies failures by reason found this: two jobs
 * with nothing to classify.
 */
export function describeFailure(error: unknown): Error {
  if (error instanceof Error && error.message !== "") return error;
  const detail =
    error instanceof Error || (typeof error === "object" && error !== null)
      ? Object.entries(error as Record<string, unknown>)
          .filter(([, value]) => value !== undefined && value !== null && value !== "")
          .map(([key, value]) => `${key}=${String(value)}`)
          .join(" ")
      : String(error);
  const described = new Error(
    `outbox relay failed with no message: ${detail === "" ? "no detail on the error object" : detail}`,
  );
  if (error instanceof Error && error.stack !== undefined) described.stack = error.stack;
  return described;
}
