// Event intake shared by POST /events and POST /hooks. Idempotent on
// insert_id: `on conflict do nothing` + the RETURNING trick tells us whether
// this delivery was the first — that is the whole exactly-once story under
// at-least-once delivery, and it costs one unique index.
//
// Which table takes that insert is the transport's business: `kafka` (the
// default) writes the outbox and the Python scrubber writes `events` after
// inspecting it; `direct` writes `events` here. Both dedupe on the same key,
// so the API's answer to the caller does not depend on the transport.
import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Pool } from "pg";
import { PG_POOL } from "../db.ts";
import { stripNullBytes } from "../common/json-safe.ts";
import { eventTypeLabel, eventsDeduped, eventsReceived } from "../common/metrics/registry.ts";
import { OutboxService } from "../pipeline/outbox.service.ts";
import { parseTransport, type Transport } from "../pipeline/transport.ts";
import { reduceHookPayload, stripBodies, type HookPayload } from "./hook-reduce.ts";
import { redactEvent } from "./redact.ts";

export interface EventInput {
  insertId: string;
  type: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}

@Injectable()
export class EventsService {
  private readonly transport: Transport;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly outbox: OutboxService,
    config: ConfigService,
  ) {
    this.transport = parseTransport(config.get<string>("TRANSPORT"));
  }

  /** @returns true when this insertId was already present (deduped). */
  async ingest(event: EventInput): Promise<boolean> {
    const clean: EventInput = {
      insertId: stripNullBytes(event.insertId),
      type: stripNullBytes(event.type),
      occurredAt: event.occurredAt,
      payload: stripNullBytes(event.payload),
    };
    const deduped =
      this.transport === "kafka" ? await this.outbox.enqueue(clean) : await this.insertDirect(clean);
    // `type` is caller-supplied on /events, so it goes through the cardinality
    // guard — an unbounded label here would be a denial of service on the obs
    // stack that the API itself would never notice.
    const type = eventTypeLabel.value(event.type);
    eventsReceived.inc({ type });
    if (deduped) eventsDeduped.inc({ type });
    return deduped;
  }

  /**
   * TRANSPORT=direct. The scrubber's redaction runs here too — the transport
   * may change where an event is inspected, never whether it is.
   */
  private async insertDirect(event: EventInput): Promise<boolean> {
    const { payload, redactions } = redactEvent(stripBodies(event.payload));
    const result = await this.pool.query(
      `insert into events (insert_id, type, payload, occurred_at, redactions)
       values ($1, $2, $3::jsonb, $4::timestamptz, $5)
       on conflict (insert_id) do nothing
       returning id`,
      [event.insertId, event.type, JSON.stringify(payload), event.occurredAt, redactions],
    );
    return result.rowCount === 0;
  }

  /**
   * Hook intake: the raw Claude Code payload is REDUCED before the row is
   * written — bodies (tool_input/tool_output/user_prompt/last_assistant_message)
   * never reach Postgres. The reduction lives in hook-reduce.ts so the M6
   * Python scrubber can be asserted to agree with it on a shared fixture.
   */
  async ingestHook(raw: HookPayload): Promise<{ stored: boolean; recognized: boolean }> {
    const reduced = reduceHookPayload(raw);
    if (reduced === null) return { stored: false, recognized: false };
    const deduped = await this.ingest(reduced);
    return { stored: !deduped, recognized: true };
  }
}
