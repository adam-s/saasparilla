#!/usr/bin/env node
// calibrate — MODEL layer. Sweeps concurrency, fits the Universal Scalability
// Law, and writes a calibration artifact that predicts throughput at
// concurrency levels nobody ran.
//
// Three layers now, and the exit codes are the difference:
//   stress.mjs     GATE   — exits 1 on a breached budget
//   api-bench.mjs  REPORT — labelled artifact for before/after, never gates
//   calibrate.mjs  MODEL  — fits α and β, never gates
//
// IT MUST NOT GATE, and that is not a style choice. The interesting part of the
// curve is PAST the budget: the knee where scaling stops being linear, and the
// peak past which throughput falls. A calibrator that stopped at the first
// breach would refuse to measure the only region worth measuring.
//
// The API must run with RATE_LIMIT_PER_MIN raised. A throttled level measures
// the limiter, not the API, and would be fitted as contention that does not
// exist — so any level that sees a 429 is EXCLUDED from the fit and named in
// the output rather than quietly averaged in.
//
// Usage: node scripts/calibrate.mjs [--label default] [--api http://localhost:3001]
//                                   [--duration 6] [--scenario query|events]
//                                   [--levels 1,2,4,8,12,16,24,32,48,64]
import autocannon from "autocannon";
import { delta, gauge, parseArgs, scrape, windowQuantile, writeArtifact } from "./lib/obs.mjs";
import { fitUsl, uslPeak, uslThroughput } from "./lib/usl.mjs";

const args = parseArgs();
const API = args.get("api") ?? "http://localhost:3001";
const LABEL = args.get("label") ?? "default";
const DURATION = Number(args.get("duration") ?? 6);
const SCENARIO = args.get("scenario") ?? "query";
const LEVELS = (args.get("levels") ?? "1,2,4,8,12,16,24,32,48,64")
  .split(",")
  .map((n) => Number(n.trim()))
  .filter((n) => Number.isInteger(n) && n >= 1)
  .sort((a, b) => a - b);

const RUN_AT = new Date().toISOString();
const PREFIX = `cal-${Date.now().toString(36)}`;
const JSON_HEADERS = { "content-type": "application/json" };
const ms = (seconds) => (seconds === null ? null : Number((seconds * 1000).toFixed(2)));

let eventSeq = 0;
const eventBody = (n) =>
  JSON.stringify({
    insertId: `${PREFIX}-${String(n).padStart(12, "0")}`,
    type: "toolUsed",
    occurredAt: RUN_AT,
    payload: { toolId: "calibrate" },
  });

const REQUESTS = {
  query: () => ({
    method: "POST",
    path: "/query",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      metrics: ["tokens.total", "sessions.count"],
      groupBy: "project",
      timeDimension: { granularity: "week", start: "2026-01-01", end: "2026-12-31" },
    }),
    route: "\\/query",
  }),
  events: () => ({
    method: "POST",
    path: "/events",
    headers: JSON_HEADERS,
    body: eventBody(0),
    // Distinct insertIds: a repeated one measures the dedup path, not ingest.
    // Mutate-and-return is the shape stress.mjs already proved against
    // autocannon; a spread into a fresh object is not the same contract.
    setupRequest: (request) => {
      request.body = eventBody((eventSeq += 1));
      return request;
    },
    route: "\\/events",
  }),
};

if (!REQUESTS[SCENARIO]) {
  console.error(`calibrate: unknown scenario '${SCENARIO}' — one of ${Object.keys(REQUESTS)}`);
  process.exit(2);
}

/**
 * Sample /metrics WHILE the load runs. Both signals below are destroyed by a
 * post-run read: pg_pool_waiting is a gauge that returns to zero once the queue
 * drains, and the event-loop lag histogram is reset by prom-client on every
 * collect. stress.mjs learned this the hard way; the same rule applies here,
 * and pool saturation is the whole point — it IS the contention term.
 */
function sampleDuringRun(intervalMs = 1000) {
  let poolMax = 0;
  let lagMaxMs = null;
  let samples = 0;
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      try {
        const text = await scrape(API);
        samples += 1;
        const waiting = gauge(text, "pg_pool_waiting");
        if (waiting !== null && waiting > poolMax) poolMax = waiting;
        const lag = ms(gauge(text, "nodejs_eventloop_lag_max_seconds"));
        if (lag !== null && (lagMaxMs === null || lag > lagMaxMs)) lagMaxMs = lag;
      } catch {
        /* a missed sample is not a failure */
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  })();
  return {
    async stop() {
      stopped = true;
      await loop;
      return { poolMax, lagMaxMs, samples };
    },
  };
}

async function measureLevel(connections) {
  const { route, ...request } = REQUESTS[SCENARIO]();
  const before = await scrape(API);
  const sampler = sampleDuringRun();
  const result = await autocannon({ url: API, connections, duration: DURATION, requests: [request] });
  const { poolMax, lagMaxMs } = await sampler.stop();
  const after = await scrape(API);

  const rateLimited = delta(before, after, "rate_limited_total");
  const serverErrors = delta(before, after, "http_requests_total", { status: "5.." });
  return {
    concurrency: connections,
    throughputPerSec: Number(result.requests.average.toFixed(1)),
    requests: result.requests.total,
    p50Ms: ms(windowQuantile(before, after, "http_request_duration_seconds", 0.5, { route })),
    p95Ms: ms(windowQuantile(before, after, "http_request_duration_seconds", 0.95, { route })),
    p99Ms: ms(windowQuantile(before, after, "http_request_duration_seconds", 0.99, { route })),
    poolWaitingMax: poolMax,
    eventLoopLagMaxMs: lagMaxMs,
    rateLimited,
    serverErrors,
    // A level that was throttled or erroring did not measure the system.
    usable: rateLimited === 0 && serverErrors === 0 && result.requests.average > 0,
  };
}

console.log(`calibrate: ${SCENARIO} against ${API}`);
console.log(`           ${LEVELS.length} levels × ${DURATION}s ≈ ${LEVELS.length * DURATION}s\n`);

const levels = [];
for (const connections of LEVELS) {
  process.stdout.write(`  N=${String(connections).padStart(3)} ... `);
  const level = await measureLevel(connections);
  levels.push(level);
  const flags = [
    level.rateLimited > 0 ? `${level.rateLimited}×429 EXCLUDED` : "",
    level.serverErrors > 0 ? `${level.serverErrors}×5xx EXCLUDED` : "",
    level.poolWaitingMax > 0 ? `pool waited ${level.poolWaitingMax}` : "",
  ].filter(Boolean);
  console.log(
    `${String(level.throughputPerSec).padStart(9)} rps  ` +
      `p50 ${String(level.p50Ms ?? "—").padStart(6)}ms  p99 ${String(level.p99Ms ?? "—").padStart(7)}ms` +
      (flags.length ? `  ${flags.join(" · ")}` : "")
  );
}

const usable = levels.filter((l) => l.usable);
const excluded = levels.filter((l) => !l.usable);

let fit = null;
let error = null;
try {
  fit = fitUsl(usable);
} catch (cause) {
  error = cause.message;
}

console.log("");
if (error) {
  console.log(`  no fit: ${error}`);
} else {
  console.log(`  γ (single-connection)  ${fit.gamma.toFixed(1)} rps`);
  console.log(`  α (contention)         ${fit.alpha.toFixed(5)}`);
  console.log(`  β (coherency)          ${fit.beta.toFixed(6)}`);
  console.log(`  R²                     ${fit.rSquared.toFixed(4)}`);
  console.log(
    `  N_max (peak)           ${Number.isFinite(fit.nMax) ? fit.nMax.toFixed(1) : "none — no coherency penalty"}`
  );
  if (Number.isFinite(fit.nMax)) {
    console.log(`  predicted peak         ${uslThroughput(fit, fit.nMax).toFixed(1)} rps`);
  }
  console.log(
    `  retrograde MEASURED    ${fit.retrogradeMeasured ? "yes — throughput fell inside the sweep" : "no — sweep did not pass the peak"}`
  );
  if (fit.thin) console.log("  ⚠ thin sweep — Gunther asks for at least six points");
  if (fit.clamped.length) console.log(`  ⚠ clamped to zero: ${fit.clamped.join(", ")}`);
  if (fit.rSquared < 0.9) console.log("  ⚠ poor fit — USL may not describe this workload");
}
if (excluded.length) {
  console.log(`  ⚠ ${excluded.length} level(s) excluded: ${excluded.map((l) => l.concurrency).join(", ")}`);
}

const artifact = {
  label: LABEL,
  scenario: SCENARIO,
  api: API,
  producedAt: RUN_AT,
  producedBy: `node scripts/calibrate.mjs --scenario ${SCENARIO} --duration ${DURATION} --levels ${LEVELS.join(",")}`,
  provenance: "measured",
  durationSecondsPerLevel: DURATION,
  levels,
  excludedLevels: excluded.map((l) => l.concurrency),
  usl: error ? { error } : fit,
};
const path = await writeArtifact(".perf", LABEL, `calibration-${SCENARIO}.json`, artifact);
console.log(`\n  → ${path}`);
