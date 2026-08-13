// The Kafka journey, end of the API's half: POST /events → outbox row →
// relay → a message on the topic with the right key and headers.
//
// TRANSPORT=kafka here (the product default) — every other suite runs
// `direct`, because under kafka the `events` row is the scrubber's to write.
// The scrubber's half is drilled in scripts/pipeline-drills.mjs.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KafkaJS } from "@confluentinc/kafka-javascript";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import type { Pool } from "pg";
import { bootTestApp } from "./support.ts";
import { OutboxService } from "../src/pipeline/outbox.service.ts";

const BROKERS = (process.env["KAFKA_BROKERS"] ?? "localhost:19092").split(",");
const TOPIC = "usage-events.pipeline-e2e";

let app: INestApplication;
let pool: Pool;
let outbox: OutboxService;

/** Reads everything currently on the topic. A fresh group id each call plus
 * fromBeginning means the assertion sees the whole topic, not the tail after
 * some other consumer's committed offset. */
interface Delivered {
  partition: number;
  message: KafkaJS.Message;
}

async function drainTopic(expected: number, timeoutMs = 8_000): Promise<Delivered[]> {
  const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers: BROKERS } });
  const consumer = kafka.consumer({
    kafkaJS: {
      groupId: `pipeline-e2e-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      fromBeginning: true,
      logLevel: KafkaJS.logLevel.NOTHING,
    },
  });
  const seen: Delivered[] = [];
  await consumer.connect();
  await consumer.subscribe({ topic: TOPIC });
  await consumer.run({
    eachMessage: async ({ partition, message }) => {
      seen.push({ partition, message });
    },
  });
  const deadline = Date.now() + timeoutMs;
  while (seen.length < expected && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 100));
  await consumer.disconnect();
  return seen;
}

beforeAll(async () => {
  // A topic recreated per run: leftovers from the last run would be
  // indistinguishable from this run's messages.
  const admin = new KafkaJS.Kafka({ kafkaJS: { brokers: BROKERS } }).admin();
  await admin.connect();
  const existing = await admin.listTopics();
  if (existing.includes(TOPIC)) {
    await admin.deleteTopics({ topics: [TOPIC] });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  await admin.createTopics({ topics: [{ topic: TOPIC, numPartitions: 3, replicationFactor: 1 }] });
  await admin.disconnect();

  const booted = await bootTestApp({
    database: "saasparilla_pipeline_e2e",
    redisDb: 11,
    env: {
      TRANSPORT: "kafka",
      KAFKA_TOPIC_EVENTS: TOPIC,
      KAFKA_BROKERS: BROKERS.join(","),
      // The relay is driven BY HAND below, so the background one is switched
      // off rather than slowed down. A long interval only made the race rare:
      // the scheduler still fires once on creation, and `attempts: 3` with
      // exponential backoff can land a retry in the middle of this suite. That
      // is the "publishes the unpublished tail" flake — it failed roughly one
      // run in four here and blocked the first green CI run.
      OUTBOX_RELAY_ENABLED: "false",
      OUTBOX_RELAY_INTERVAL_MS: "600000",
    },
  });
  app = booted.app;
  pool = booted.pool;
  outbox = app.get(OutboxService);
}, 120_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const event = (insertId: string, payload: Record<string, unknown>): Record<string, unknown> => ({
  insertId,
  type: "toolUsed",
  occurredAt: "2026-08-12T17:00:00.000Z",
  payload,
});

describe("intake writes the outbox, not events", () => {
  it("accepts the event, stores one outbox row, and writes no events row", async () => {
    await request(app.getHttpServer())
      .post("/events")
      .send(event("kafka-1", { session_id: "sess-a", tool: "Bash" }))
      .expect(202, { deduped: false });

    const rows = await pool.query(
      "select insert_id, topic, msg_key, payload, published_at from outbox where insert_id = $1",
      ["kafka-1"],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].topic).toBe(TOPIC);
    expect(rows.rows[0].msg_key).toBe("sess-a"); // keyed by the entity needing order
    expect(rows.rows[0].published_at).toBeNull();

    // The scrubber writes `events`, after inspecting. Nothing has inspected
    // this event yet, so nothing may have stored it.
    const events = await pool.query("select count(*)::int as n from events");
    expect(events.rows[0].n).toBe(0);
  });

  it("dedupes a redelivered insertId at receipt", async () => {
    await request(app.getHttpServer())
      .post("/events")
      .send(event("kafka-1", { session_id: "sess-a", tool: "Bash" }))
      .expect(202, { deduped: true });
    const rows = await pool.query("select count(*)::int as n from outbox where insert_id = $1", [
      "kafka-1",
    ]);
    expect(rows.rows[0].n).toBe(1);
  });

  it("strips body fields before the row exists — the outbox is Postgres too", async () => {
    await request(app.getHttpServer())
      .post("/events")
      .send(event("kafka-bodies", { session_id: "sess-a", tool_input: { content: "SECRET BODY" } }))
      .expect(202);
    const rows = await pool.query("select payload from outbox where insert_id = $1", [
      "kafka-bodies",
    ]);
    expect(JSON.stringify(rows.rows[0].payload)).not.toContain("SECRET BODY");
    expect(rows.rows[0].payload.payload).toEqual({ session_id: "sess-a" });
  });

  it("keys on insertId when the event has no session", async () => {
    await request(app.getHttpServer())
      .post("/events")
      .send(event("kafka-nosession", { job: "dagster_run" }))
      .expect(202);
    const rows = await pool.query("select msg_key from outbox where insert_id = $1", [
      "kafka-nosession",
    ]);
    expect(rows.rows[0].msg_key).toBe("kafka-nosession");
  });
});

describe("the relay", () => {
  it("publishes the unpublished tail and marks it, once", async () => {
    // Positive precondition FIRST, so a future failure says WHICH thing broke:
    // "the rows were never written" and "relay under-published" are different
    // bugs, and `expected 2 to be 3` alone cannot tell them apart. It could
    // not, in CI, which is why this line exists.
    expect(await outbox.depth()).toBe(3);
    const published = await outbox.relay();
    expect(published).toBe(3); // the three distinct insertIds above
    expect(await outbox.relay()).toBe(0); // nothing left to owe
    expect(await outbox.depth()).toBe(0);
  });

  it("clears the payload as it publishes — a published row keeps only its key", async () => {
    const rows = await pool.query(
      "select payload, published_at from outbox where insert_id = $1",
      ["kafka-1"],
    );
    expect(rows.rows[0].published_at).not.toBeNull();
    expect(rows.rows[0].payload).toEqual({});
  });

  it("the messages are on the topic, keyed and with provenance headers", async () => {
    const delivered = await drainTopic(3);
    expect(delivered).toHaveLength(3);

    const first = delivered.find((d) => d.message.value?.toString().includes('"kafka-1"'));
    expect(first).toBeDefined();
    const body = JSON.parse(first!.message.value!.toString());
    expect(body.insertId).toBe("kafka-1");
    expect(body.type).toBe("toolUsed");
    expect(body.payload).toEqual({ session_id: "sess-a", tool: "Bash" });
    expect(first!.message.key?.toString()).toBe("sess-a");
    expect(first!.message.headers?.["insert_id"]?.toString()).toBe("kafka-1");

    // Same session ⇒ same key ⇒ same partition: the ordering guarantee the
    // key exists for. (kafka-bodies also keys on sess-a.)
    const sessA = delivered.filter((d) => d.message.key?.toString() === "sess-a");
    expect(sessA).toHaveLength(2);
    expect(new Set(sessA.map((d) => d.partition)).size).toBe(1);
  });
});

describe("a backlog larger than one batch", () => {
  it("drains in bounded passes rather than one unbounded transaction", async () => {
    // 250 rows against a 200-row claim: the first pass must take exactly the
    // batch, the second the remainder. An unbounded relay would hold one
    // transaction open across an arbitrarily long produce.
    const rows = Array.from({ length: 250 }, (_, i) => `('backlog-${i}', $1, 'k', '{}'::jsonb)`);
    await pool.query(
      `insert into outbox (insert_id, topic, msg_key, payload) values ${rows.join(",")}`,
      [TOPIC],
    );
    try {
      expect(await outbox.depth()).toBe(250);
      expect(await outbox.relay()).toBe(200);
      expect(await outbox.relay()).toBe(50);
      expect(await outbox.depth()).toBe(0);
    } finally {
      await pool.query("delete from outbox where insert_id like 'backlog-%'");
    }
  });
});
