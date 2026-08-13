#!/usr/bin/env node
// pipeline-drills — the ASSERTING layer for the Kafka pipeline
// (observability.md §4; 06-verification.md §Pipeline). Exits 1 on any failure.
//
// It owns its own world and cleans it up: a dedicated database, a dedicated
// topic pair, its own Redis logical db, its own API and scrubber processes on
// their own ports. Nothing here touches the dev stack's data, and the drills
// stop and start the BROKER, which no shared-fixture test could do safely.
//
// The drills, in order (each one names the failure it is about):
//   1. journey        an event POSTed to /events is in Postgres within 5 s
//   2. redaction      a seeded AWS key is stored redacted and counted
//   3. dedup          the same insertId from 10 workers is one row
//   4. duplicate      the same message delivered twice is still one row
//   5. broker down    the outbox accumulates, the API stays healthy, it drains
//   6. poison         a bad message goes to the DLT and the partition flows on
//   7. scrubber down  consumer lag rises on the API's /metrics, then clears
//   8. postgres down  the consumer parks and redelivers; nothing dead-letters
//   9. catalog        every scrubber-owned catalog metric is on its /metrics
//  10. queues clean   every BullMQ failed queue is empty at the end
//
// Usage: node scripts/pipeline-drills.mjs [--keep] [--verbose]
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { ROOT, parseArgs, scrape, sum } from "./lib/obs.mjs";
// The catalog is the source of truth for "every metric" — enumerated, never
// hand-listed. Node strips the types on import.
import { METRIC_CATALOG } from "../apps/api/src/common/metrics/catalog.ts";

const args = parseArgs();
const KEEP = args.has("keep");
const VERBOSE = args.has("verbose");

const DB = "saasparilla_drill";
const PG_ADMIN = process.env.TEST_DATABASE_URL ?? "postgresql://saas:saas@localhost:5434/saasparilla";
const PG_URL = PG_ADMIN.replace(/\/[^/]+$/, `/${DB}`);
const REDIS_URL = (process.env.TEST_REDIS_URL ?? "redis://localhost:6381").replace(/\/\d+$/, "") + "/10";
const BROKERS = process.env.KAFKA_BROKERS ?? "localhost:19092";
const TOPIC = "usage-events.drill";
const DLT = `${TOPIC}.dlt`;
const GROUP = "scrubber-drill";
const API = "http://localhost:3011";
const SCRUBBER = "http://localhost:8110";

const results = [];
const record = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : ` — ${detail}`}`);
};
const log = (message) => console.log(`▸ ${message}`);
const debug = (message) => VERBOSE && console.log(`  ${message}`);

// ---------------------------------------------------------------- helpers

const run = (command, argv, options = {}) =>
  new Promise((resolve) => {
    const child = spawn(command, argv, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], ...options });
    let out = "";
    child.stdout?.on("data", (b) => (out += b));
    child.stderr?.on("data", (b) => (out += b));
    child.on("close", (code) => resolve({ code, out }));
  });

const psql = async (sql) => {
  const result = await run("docker", [
    "compose", "exec", "-T", "postgres",
    "psql", "-U", "saas", "-d", DB, "-tAc", sql,
  ]);
  if (result.code !== 0) throw new Error(`psql failed: ${result.out.slice(-300)}`);
  return result.out.trim();
};
const count = async (sql) => Number(await psql(sql));

const rpk = (argv) =>
  run("docker", ["compose", "exec", "-T", "redpanda", "rpk", ...argv, "-X", "brokers=redpanda:9092"]);

const post = async (body, path = "/events") => {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

/** Polls until `check` returns truthy or the deadline passes. Returns elapsed
 *  ms, or null on timeout — the caller decides whether that is a failure. */
const until = async (check, timeoutMs = 15_000, stepMs = 100) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return Date.now() - started;
    await sleep(stepMs);
  }
  return null;
};

const waitForHttp = async (url, timeoutMs) =>
  until(async () => {
    try {
      return (await fetch(url, { signal: AbortSignal.timeout(1_000) })).ok;
    } catch {
      return false;
    }
  }, timeoutMs, 250);

const event = (insertId, payload, type = "toolUsed") => ({
  insertId,
  type,
  occurredAt: new Date().toISOString(),
  payload,
});

/**
 * Clears relay jobs that exhausted their retries during a DELIBERATE outage.
 * Those failures are the retry design working (removeOnFail keeps them
 * visible for operators — pipeline.module.ts), and their events already
 * landed via a later relay pass; whether any job exhausts its 3 attempts
 * depends on how long `docker stop` takes, so leaving them made the final
 * queues-clean drill a coin flip (2 failed jobs on the third 27/27 run).
 * Each outage drill cleans its own wreckage; the final drill then
 * deterministically asserts the acceptance clause's steady state — zero
 * UNEXPLAINED failures.
 */
const cleanOutageFailures = async () => {
  const result = await run(
    "node",
    [
      "--input-type=module",
      "-e",
      `import { Queue } from "bullmq";
       import Redis from "ioredis";
       // an ioredis instance, not hand-parsed host/port: the URL carries the
       // logical db, and dropping it is exactly the M5 BullMQ bug
       const connection = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
       const queue = new Queue("outbox-relay", { connection });
       // Print each job's failedReason so the caller can prove it removed
       // outage wreckage and not a genuine relay defect.
       const failed = await queue.getFailed(0, 1000);
       for (const job of failed)
         console.log(
           "REASON " + JSON.stringify({ reason: job.failedReason ?? "", attempts: job.attemptsMade }),
         );
       const cleaned = await queue.clean(0, 1000, "failed");
       console.log(cleaned.length);
       await queue.close();
       connection.disconnect();`,
    ],
    { cwd: `${ROOT}/apps/api`, env: { ...process.env, REDIS_URL } },
  );
  const lines = result.out.trim().split("\n");
  const reasons = lines
    .filter((line) => line.startsWith("REASON "))
    .map((line) => JSON.parse(line.slice(7)))
    .map((job) => `${job.reason} (after ${job.attempts} attempts)`);
  const cleaned = Number(lines[lines.length - 1] ?? 0);
  // Only broker/connection failures are this drill's own wreckage. Anything
  // else is a relay defect, and sweeping it away silently would be exactly
  // the "weaken a check to go green" move the protocol forbids.
  // Two ways to be unexplained: a reason that is not a connection failure, or
  // no reason at all. A blank failedReason is a dead end for the operator
  // bullmq_jobs_failed sends here, so describeFailure() guarantees text and
  // this asserts the guarantee.
  // ECONN* as a family, not ECONNREFUSED alone: stopping Postgres mid-write
  // produces `read ECONNRESET`, which the narrower pattern called
  // "unexplained" and failed the drill for doing exactly what it was told to.
  const unexplained = reasons.filter(
    (reason) =>
      /^\s*\(after/.test(reason) ||
      !/broker|connect|transport|timed out|timeout|Local:|ECONN\w*|socket|reset|terminating/i.test(
        reason,
      ),
  );
  record(
    `the ${cleaned} failed relay job(s) are all outage-induced`,
    unexplained.length === 0,
    unexplained.length === 0 ? reasons[0]?.slice(0, 80) ?? "none failed" : unexplained.join(" | "),
  );
  if (cleaned > 0) log(`   cleaned ${cleaned} outage-induced failed relay job(s)`);
  return cleaned;
};

// ---------------------------------------------------------------- setup

let api = null;
let scrubber = null;

async function setup() {
  log("preparing the drill database, topics and Redis db");
  const admin = ["compose", "exec", "-T", "postgres", "psql", "-U", "saas", "-d", "saasparilla", "-c"];
  await run("docker", [...admin, `drop database if exists ${DB} with (force)`]);
  const created = await run("docker", [...admin, `create database ${DB}`]);
  if (created.code !== 0) throw new Error(`could not create ${DB}: ${created.out.slice(-300)}`);
  const migrated = await run("pnpm", ["--filter", "api", "migrate"], {
    env: { ...process.env, DATABASE_URL: PG_URL },
  });
  if (migrated.code !== 0) throw new Error(`migrate failed: ${migrated.out.slice(-400)}`);

  // Recreated, not reused: leftovers from the last run are indistinguishable
  // from this run's messages, and offsets from the last run would be
  // committed for this run's group.
  for (const topic of [TOPIC, DLT]) await rpk(["topic", "delete", topic]);
  await rpk(["group", "delete", GROUP]);
  await sleep(1_000);
  await rpk(["topic", "create", TOPIC, "-p", "3", "-r", "1"]);
  await rpk(["topic", "create", DLT, "-p", "1", "-r", "1"]);

  log("building the API from HEAD");
  const build = await run("pnpm", ["--filter", "api", "build"]);
  if (build.code !== 0) throw new Error(`api build failed: ${build.out.slice(-400)}`);

  await startApi();
  await startScrubber();
}

const drillEnv = {
  DATABASE_URL: PG_URL,
  REDIS_URL,
  KAFKA_BROKERS: BROKERS,
  KAFKA_TOPIC_EVENTS: TOPIC,
  KAFKA_GROUP_ID: GROUP,
  TRANSPORT: "kafka",
};

async function startApi() {
  api = spawn("node", ["dist/main.js"], {
    cwd: `${ROOT}/apps/api`,
    env: {
      ...process.env,
      ...drillEnv,
      PORT: "3011",
      INGEST_ENABLED: "false",
      RATE_LIMIT_PER_MIN: "10000000",
      OUTBOX_RELAY_INTERVAL_MS: "500",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  api.stdout.on("data", (b) => debug(`api: ${b.toString().trim()}`));
  api.stderr.on("data", (b) => debug(`api! ${b.toString().trim()}`));
  const up = await waitForHttp(`${API}/healthz`, 60_000);
  if (up === null) throw new Error("the API never became healthy on :3011");
  log(`API up on :3011 (${up} ms)`);
}

async function startScrubber() {
  scrubber = spawn("uv", ["run", "--quiet", "python", "-m", "scrubber"], {
    cwd: `${ROOT}/services/scrubber`,
    env: { ...process.env, ...drillEnv, SCRUBBER_PORT: "8110", SCRUBBER_COMMIT_EVERY: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  scrubber.stdout.on("data", (b) => debug(`scrubber: ${b.toString().trim()}`));
  scrubber.stderr.on("data", (b) => debug(`scrubber! ${b.toString().trim()}`));
  const up = await waitForHttp(`${SCRUBBER}/healthz`, 60_000);
  if (up === null) throw new Error("the scrubber never became healthy on :8110");
  log(`scrubber up on :8110 (${up} ms)`);
}

const stop = async (child) => {
  if (child === null || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([new Promise((r) => child.once("exit", r)), sleep(10_000)]);
  if (child.exitCode === null) child.kill("SIGKILL");
};

async function teardown() {
  await stop(api);
  await stop(scrubber);
  if (KEEP) {
    console.log(`\nkept: database ${DB}, topics ${TOPIC} / ${DLT}, group ${GROUP}`);
    return;
  }
  await run("docker", [
    "compose", "exec", "-T", "postgres", "psql", "-U", "saas", "-d", "saasparilla",
    "-c", `drop database if exists ${DB} with (force)`,
  ]);
  for (const topic of [TOPIC, DLT]) await rpk(["topic", "delete", topic]);
  await rpk(["group", "delete", GROUP]);
}

// ---------------------------------------------------------------- drills

async function drillJourney() {
  log("drill 1 — the journey, end to end, under 5 s");
  const started = Date.now();
  const posted = await post(event("drill-journey", { session_id: "sess-journey", tool: "Bash" }));
  const elapsed = await until(
    async () => (await count("select count(*) from events where insert_id = 'drill-journey'")) === 1,
    10_000,
  );
  const total = elapsed === null ? null : Date.now() - started;
  record(
    "an event POSTed to /events reaches Postgres through the topic within 5 s",
    posted.status === 202 && total !== null && total < 5_000,
    total === null ? "never arrived within 10 s" : `${total} ms`,
  );
  // The transport is invisible to the contract: what lands must be the event
  // that was sent, not a Kafka-shaped approximation of it.
  const payload = await psql("select payload::text from events where insert_id = 'drill-journey'");
  record(
    "the stored payload is the posted payload",
    payload.includes('"session_id": "sess-journey"') && payload.includes('"tool": "Bash"'),
    payload,
  );
}

async function drillRedaction() {
  log("drill 2 — the flagship: a seeded AWS key in a session title");
  const before = sum(await scrape(SCRUBBER), "scrubber_redactions_total", { secret_type: "aws-key" });
  await post(
    event("drill-secret", {
      session_id: "sess-secret",
      title: "wire up billing AKIAIOSFODNN7EXAMPLE",
      tool_input: { content: "SECRET BODY" },
    }),
  );
  const arrived = await until(
    async () => (await count("select count(*) from events where insert_id = 'drill-secret'")) === 1,
  );
  const stored = arrived === null ? "" : await psql(
    "select payload::text from events where insert_id = 'drill-secret'",
  );
  record(
    "the key is stored as [REDACTED:aws-key], never in the clear",
    stored.includes("[REDACTED:aws-key]") && !stored.includes("AKIAIOSFODNN7EXAMPLE"),
    stored,
  );
  record(
    "the body field never reached Postgres",
    stored !== "" && !stored.includes("SECRET BODY") && !stored.includes("tool_input"),
    stored,
  );
  const redactions = arrived === null ? -1 : Number(
    await psql("select redactions from events where insert_id = 'drill-secret'"),
  );
  record("the row counts its own redactions", redactions === 1, `redactions=${redactions}`);
  const after = sum(await scrape(SCRUBBER), "scrubber_redactions_total", { secret_type: "aws-key" });
  record(
    "scrubber_redactions_total{secret_type=\"aws-key\"} advanced by exactly 1",
    after - before === 1,
    `${before} → ${after}`,
  );
}

async function drillDedup() {
  log("drill 3 — the same insertId from 10 workers");
  const body = event("drill-dedup", { session_id: "sess-dedup" });
  const replies = await Promise.all(Array.from({ length: 10 }, () => post(body)));
  const accepted = replies.filter((r) => r.body.deduped === false).length;
  record(
    "exactly one of 10 concurrent posts is the first",
    accepted === 1,
    `${accepted} winners, statuses ${[...new Set(replies.map((r) => r.status))].join("/")}`,
  );
  await until(
    async () => (await count("select count(*) from events where insert_id = 'drill-dedup'")) === 1,
  );
  const rows = await count("select count(*) from events where insert_id = 'drill-dedup'");
  const outbox = await count("select count(*) from outbox where insert_id = 'drill-dedup'");
  record("10 workers, 1 events row, 1 outbox row", rows === 1 && outbox === 1, `${rows} / ${outbox}`);
}

async function drillDuplicateDelivery() {
  log("drill 4 — the same message delivered twice");
  // Produced straight to the topic, bypassing the outbox: at-least-once
  // delivery is the contract, so the consumer's idempotent write is what has
  // to absorb it. The outbox's unique index must not be what saves us here.
  const message = JSON.stringify(
    event("drill-duplicate", { session_id: "sess-dup" }),
  );
  for (let i = 0; i < 2; i += 1) {
    const produced = await run("docker", [
      "compose", "exec", "-T", "redpanda",
      "sh", "-c", `echo '${message}' | rpk topic produce ${TOPIC} -k sess-dup -X brokers=redpanda:9092`,
    ]);
    if (produced.code !== 0) throw new Error(`produce failed: ${produced.out.slice(-200)}`);
  }
  await until(
    async () =>
      (await count("select count(*) from events where insert_id = 'drill-duplicate'")) === 1,
  );
  await sleep(1_500); // give a second row the chance to appear before asserting it did not
  const rows = await count("select count(*) from events where insert_id = 'drill-duplicate'");
  record("duplicate delivery leaves the row count unchanged", rows === 1, `${rows} row(s)`);
}

async function drillBrokerDown() {
  log("drill 5 — broker down: the outbox accumulates, then drains");
  await run("docker", ["compose", "stop", "redpanda"]);
  const posts = [];
  for (let i = 0; i < 5; i += 1)
    posts.push(await post(event(`drill-outage-${i}`, { session_id: "sess-outage" })));
  record(
    "the API still accepts events with the broker down",
    posts.every((r) => r.status === 202),
    `statuses ${[...new Set(posts.map((r) => r.status))].join("/")}`,
  );
  const pending = await count("select count(*) from outbox where published_at is null");
  record("the outbox accumulates them instead of losing them", pending >= 5, `${pending} unpublished`);

  log("   restarting the broker");
  await run("docker", ["compose", "start", "redpanda"]);
  const drained = await until(
    async () => (await count("select count(*) from outbox where published_at is null")) === 0,
    90_000,
    500,
  );
  record("the outbox drains once the broker returns", drained !== null, `${drained ?? "never"} ms`);
  const stored = await until(
    async () => (await count("select count(*) from events where insert_id like 'drill-outage-%'")) === 5,
    60_000,
    500,
  );
  const landed = await count("select count(*) from events where insert_id like 'drill-outage-%'");
  record("zero loss: all 5 events are in Postgres", landed === 5, `${landed}/5 after ${stored ?? ">60000"} ms`);
  await cleanOutageFailures();
}

/** One message off the DLT, as rpk's JSON. `-o start` so a re-read sees the
 *  same message rather than waiting for a new one. */
const readDlt = async () =>
  (
    await run("docker", [
      "compose", "exec", "-T", "redpanda",
      "rpk", "topic", "consume", DLT, "-n", "1", "-o", "start", "-X", "brokers=redpanda:9092",
    ])
  ).out;

async function drillPoison() {
  log("drill 6 — a poison message");
  const produced = await run("docker", [
    "compose", "exec", "-T", "redpanda",
    "sh", "-c", `echo '{"nope":true}' | rpk topic produce ${TOPIC} -k poison -X brokers=redpanda:9092`,
  ]);
  if (produced.code !== 0) throw new Error(`produce failed: ${produced.out.slice(-200)}`);

  const consumed = await until(async () => (await readDlt()).includes("nope"), 20_000, 500);
  record("the poison message lands on the dead-letter topic", consumed !== null, `${consumed ?? ">20000"} ms`);

  const dlt = await readDlt();
  const provenance = ["original_topic", "original_partition", "original_offset", "error"];
  record(
    "it carries provenance headers",
    provenance.every((h) => dlt.includes(h)),
    provenance.filter((h) => !dlt.includes(h)).join(", ") || "all four present",
  );
  record(
    "the original bytes are preserved, not a cleaned-up version",
    dlt.includes('{\\"nope\\":true}') || dlt.includes('{"nope":true}'),
    dlt.split("\n").find((line) => line.includes("nope")) ?? "",
  );

  // The point of a DLT: the partition is not blocked behind the bad message.
  await post(event("drill-after-poison", { session_id: "poison" }));
  const flowed = await until(
    async () =>
      (await count("select count(*) from events where insert_id = 'drill-after-poison'")) === 1,
    20_000,
  );
  record("the partition keeps flowing behind it", flowed !== null, `${flowed ?? ">20000"} ms`);
}

async function drillScrubberDown() {
  log("drill 7 — scrubber down: the lag alarm rises on the API");
  await stop(scrubber);
  scrubber = null;
  for (let i = 0; i < 5; i += 1)
    await post(event(`drill-lag-${i}`, { session_id: "sess-lag" }));

  // Lag is read from the API on purpose: the consumer's own /metrics is gone.
  const rose = await until(async () => {
    const samples = await scrape(API);
    return sum(samples, "kafka_consumer_lag", { topic: TOPIC.replace(/\./g, "\\.") }) >= 5;
  }, 30_000, 500);
  const lag = sum(await scrape(API), "kafka_consumer_lag", { topic: TOPIC.replace(/\./g, "\\.") });
  record("kafka_consumer_lag rises while the consumer is down", rose !== null, `lag=${lag}`);

  log("   restarting the scrubber");
  await startScrubber();
  const cleared = await until(async () => {
    const samples = await scrape(API);
    return sum(samples, "kafka_consumer_lag", { topic: TOPIC.replace(/\./g, "\\.") }) === 0;
  }, 60_000, 500);
  record("the lag clears once it is back", cleared !== null, `${cleared ?? ">60000"} ms`);
  const landed = await count("select count(*) from events where insert_id like 'drill-lag-%'");
  record("nothing was lost while it was down", landed === 5, `${landed}/5`);
}

async function drillPostgresDown() {
  log("drill 8 — Postgres down: the consumer parks, it does not crash or dead-letter");
  // Ordering matters: the events must already be ON the topic before Postgres
  // goes away, because the relay reads the outbox from the same database.
  await stop(scrubber);
  scrubber = null;
  for (let i = 0; i < 3; i += 1)
    await post(event(`drill-pgdown-${i}`, { session_id: "sess-pgdown" }));
  const published = await until(
    async () => (await count("select count(*) from outbox where published_at is null")) === 0,
    30_000,
    250,
  );
  record("the events are on the topic before the outage", published !== null, `${published} ms`);

  await run("docker", ["compose", "stop", "postgres"]);
  await startScrubber();
  // 12 s, not 6: long enough that the relay's 3 attempts (2 s exponential
  // backoff) DETERMINISTICALLY exhaust, so the failed-queue assertions below
  // are exercised every run instead of on a coin flip — and long enough for
  // several consumer poll/retry cycles, where a bad rewind would crash the
  // loop on the first one.
  await sleep(12_000);
  const health = await fetch(`${SCRUBBER}/healthz`)
    .then((r) => r.json())
    .catch(() => ({ consuming: false }));
  record(
    "the consumer survives a database outage and keeps consuming",
    health.consuming === true,
    JSON.stringify(health),
  );
  record("a database outage does not dead-letter anything", health.deadLettered === 0, JSON.stringify(health));

  log("   restarting Postgres");
  await run("docker", ["compose", "start", "postgres"]);
  const recovered = await until(
    async () =>
      (await count("select count(*) from events where insert_id like 'drill-pgdown-%'")) === 3,
    90_000,
    500,
  );
  record("the parked messages land once it returns", recovered !== null, `${recovered ?? ">90000"} ms`);

  // The API must survive it too. pg emits 'error' on every idle client lost
  // to a restart, and an unhandled 'error' event kills the process — which is
  // exactly what this drill found the first time it ran.
  const apiAlive = await waitForHttp(`${API}/healthz`, 30_000);
  record("the API survived the restart and answers again", apiAlive !== null, `${apiAlive ?? ">30000"} ms`);
  await cleanOutageFailures();
}

async function drillScrubberCatalog() {
  log("drill 9 — every scrubber-owned catalog metric is on the scrubber's /metrics");
  // 06-verification §Obs asks for the catalog "all present at /metrics (API
  // AND scrubber both)"; catalog.test.ts only ever enumerated the API's half.
  const owned = METRIC_CATALOG.filter((m) => m.owner === "scrubber" && m.status === "live");
  const samples = await scrape(SCRUBBER);
  const names = new Set(samples.map((s) => s.name));
  const missing = owned.filter(
    (m) => !["", "_count", "_sum", "_bucket"].some((suffix) => names.has(`${m.name}${suffix}`)),
  );
  record(
    `all ${owned.length} scrubber-owned catalog metrics are exported`,
    owned.length > 0 && missing.length === 0,
    missing.length === 0 ? owned.map((m) => m.name).join(", ") : `missing: ${missing.map((m) => m.name).join(", ")}`,
  );
  // Labels too: a counter whose label set drifted answers a different question.
  for (const metric of owned.filter((m) => m.labels.length > 0)) {
    const series = samples.filter((s) => s.name.startsWith(metric.name));
    const wrong = series.filter(
      (s) => JSON.stringify(Object.keys(s.labels).sort()) !== JSON.stringify([...metric.labels].sort()),
    );
    record(
      `${metric.name} carries exactly its documented labels (${metric.labels.join(", ")})`,
      series.length > 0 && wrong.length === 0,
      series.length === 0 ? "no series at all" : `${series.length} series, ${wrong.length} wrong`,
    );
  }
}

async function drillQueuesClean() {
  log("drill 10 — the job spine is clean (outage-induced failures were cleaned by their drills)");
  const samples = await scrape(API);
  const failed = samples.filter((s) => s.name === "bullmq_jobs_failed");
  const offenders = failed.filter((s) => s.value > 0).map((s) => `${s.labels.queue}=${s.value}`);
  record(
    "every BullMQ failed queue is empty",
    failed.length > 0 && offenders.length === 0,
    failed.length === 0 ? "no bullmq_jobs_failed series at all" : offenders.join(", ") || `${failed.length} queues`,
  );
  const dlt = sum(samples, "dlt_depth");
  record("dlt_depth reports the parked poison message", dlt === 1, `dlt_depth=${dlt}`);
}

// ---------------------------------------------------------------- main

try {
  await setup();
  await drillJourney();
  await drillRedaction();
  await drillDedup();
  await drillDuplicateDelivery();
  await drillBrokerDown();
  await drillPoison();
  await drillScrubberDown();
  await drillPostgresDown();
  await drillScrubberCatalog();
  await drillQueuesClean();
} catch (e) {
  record("the drills ran to completion", false, e.message);
} finally {
  await teardown();
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
