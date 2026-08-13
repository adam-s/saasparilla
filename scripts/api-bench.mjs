#!/usr/bin/env node
// api-bench — REPORT layer (observability.md §4). Runs autocannon against a
// seeded API and writes a labelled artifact so two runs can be diffed:
//   node scripts/api-bench.mjs --label baseline
//   ...change something...
//   node scripts/api-bench.mjs --label after-memo
//
// It never exits 1 on a slow number. Gating is stress.mjs's job; a report tool
// that fails builds stops being run, and then the before/after comparison that
// justifies an optimisation does not exist.
//
// The API must be started with RATE_LIMIT_PER_MIN raised — /query and /events
// are rate-limited at 100/min, which a load generator trips in under a second.
// The run reports the 429 count so a throttled result cannot be mistaken for a
// slow one.
//
// Usage: node scripts/api-bench.mjs [--label baseline] [--api http://localhost:3001]
//                                   [--duration 10] [--connections 10]
import autocannon from "autocannon";
import {
  delta,
  gauge,
  loadBudgets,
  parseArgs,
  scrape,
  windowQuantile,
  writeArtifact,
} from "./lib/obs.mjs";

const args = parseArgs();
const API = args.get("api") ?? "http://localhost:3001";
const LABEL = args.get("label") ?? "unlabeled";
const DURATION = Number(args.get("duration") ?? 10);
const CONNECTIONS = Number(args.get("connections") ?? 10);

const JSON_HEADERS = { "content-type": "application/json" };

/** A body that exercises the real query path: joins, grouping, bucketing. */
const QUERY_BODY = {
  metrics: ["tokens.total", "sessions.count"],
  groupBy: "project",
  timeDimension: { granularity: "week", start: "2026-01-01", end: "2026-12-31" },
};

/** Fixed at run start so every generated body has identical length. */
const RUN_AT = new Date().toISOString();
const EVENT_PREFIX = `bench-${LABEL}`;
let eventCounter = 0;

const eventBody = (n) =>
  JSON.stringify({
    insertId: `${EVENT_PREFIX}-${String(n).padStart(12, "0")}`,
    type: "toolUsed",
    occurredAt: RUN_AT,
    payload: { toolId: "bench" },
  });

const warmupEventBody = () =>
  JSON.stringify({
    insertId: `${EVENT_PREFIX}-warmup-${RUN_AT}`,
    type: "toolUsed",
    occurredAt: RUN_AT,
    payload: { toolId: "bench" },
  });

const scenarios = [
  {
    id: "query.warm",
    description: "identical POST /query — served from the read-through cache",
    request: { method: "POST", path: "/query", headers: JSON_HEADERS, body: JSON.stringify(QUERY_BODY) },
    budget: "api.query.warm.p95_ms",
    quantile: 0.95,
  },
  {
    id: "query.cold",
    // `fresh` is a BODY field, not a query parameter: an early version of this
    // script sent ?fresh=1, which /query ignores, and the "cold" scenario
    // quietly measured the cache — identical numbers to the warm run, which is
    // exactly what gave it away.
    description: "POST /query with fresh:true — cache read bypassed, Postgres every time",
    request: {
      method: "POST",
      path: "/query",
      headers: JSON_HEADERS,
      body: JSON.stringify({ ...QUERY_BODY, fresh: true }),
    },
    budget: "api.query.cold.p95_ms",
    quantile: 0.95,
  },
  {
    id: "events.firehose",
    description: "POST /events with a unique insertId per request (the INSERT path)",
    request: {
      method: "POST",
      path: "/events",
      headers: JSON_HEADERS,
      body: eventBody(0),
      // A unique id per request is what makes this an insert benchmark rather
      // than a dedup benchmark. autocannon keeps the content-length it
      // computed from the initial body, so every generated body MUST be the
      // same length — hence the zero-padded counter and the fixed timestamp.
      // (autocannon's own `idReplacement` changes the length and the server
      // then waits forever for bytes that never come: 0 requests, 0 errors,
      // and a silent "request aborted" in the API log.)
      setupRequest: (request) => {
        request.body = eventBody(++eventCounter);
        return request;
      },
    },
    budget: "api.events.p99_ms",
    quantile: 0.99,
  },
];

async function warmUp(scenario) {
  // One request before the timer: the first /query compiles plans and fills the
  // pool, and folding that into p99 makes every run look worse than the service
  const res = await fetch(`${API}${scenario.request.path}`, {
    method: scenario.request.method,
    headers: scenario.request.headers,
    // its own id, so the warm-up never collides with a generated one
    body: scenario.id === "events.firehose" ? warmupEventBody() : scenario.request.body,
  });
  return res.status;
}

async function run(scenario) {
  const status = await warmUp(scenario);
  const before = await scrape(API);
  const result = await autocannon({
    url: API,
    connections: CONNECTIONS,
    duration: DURATION,
    requests: [scenario.request],
  });
  const after = await scrape(API);

  const routeMatch = { route: scenario.request.path.split("?")[0].replace(/\//g, "\\/") };
  return {
    id: scenario.id,
    description: scenario.description,
    warmupStatus: status,
    requests: result.requests.total,
    throughputPerSec: Number(result.requests.average.toFixed(1)),
    // autocannon measures at the client (queueing included); the histogram
    // measures server-side. Both are reported: a gap between them IS the
    // finding when a run saturates the event loop.
    clientLatencyMs: {
      p50: result.latency.p50,
      p95: result.latency.p97_5,
      p99: result.latency.p99,
      max: result.latency.max,
    },
    serverLatencyMs: {
      p50: msOrNull(windowQuantile(before, after, "http_request_duration_seconds", 0.5, routeMatch)),
      p95: msOrNull(windowQuantile(before, after, "http_request_duration_seconds", 0.95, routeMatch)),
      p99: msOrNull(windowQuantile(before, after, "http_request_duration_seconds", 0.99, routeMatch)),
    },
    non2xx: result.non2xx,
    errors: result.errors,
    rateLimited: delta(before, after, "rate_limited_total"),
    serverErrors: delta(before, after, "http_requests_total", { status: "5.." }),
    eventLoopLagP99Ms: msOrNull(gauge(after, "nodejs_eventloop_lag_p99_seconds")),
    poolWaiting: gauge(after, "pg_pool_waiting"),
    cacheHits: delta(before, after, "query_cache_hits_total"),
    cacheMisses: delta(before, after, "query_cache_misses_total"),
    budget: scenario.budget,
    budgetQuantile: scenario.quantile,
  };
}

const msOrNull = (seconds) => (seconds === null ? null : Number((seconds * 1000).toFixed(2)));

const budgets = await loadBudgets();
const started = new Date().toISOString();

// Fail fast and loudly rather than benchmarking a dead port for 30 seconds.
const health = await fetch(`${API}/healthz`).catch(() => null);
if (health === null) {
  console.error(`api-bench: nothing answering at ${API} — start the API first`);
  process.exit(1);
}
const metricsProbe = await fetch(`${API}/metrics`);
if (!metricsProbe.ok) {
  console.error(
    `api-bench: ${API}/metrics answered ${metricsProbe.status} — that server predates the metrics endpoint. Rebuild and restart it.`,
  );
  process.exit(1);
}

const results = [];
for (const scenario of scenarios) {
  console.log(`\n▸ ${scenario.id} — ${scenario.description}`);
  const result = await run(scenario);
  results.push(result);
  const observed = result.serverLatencyMs[`p${Math.round(result.budgetQuantile * 100)}`];
  const target = budgets[result.budget];
  const verdict = observed === null ? "no data" : observed <= target ? "within" : "OVER";
  console.log(
    `  ${result.throughputPerSec}/s · server p50/p95/p99 ${fmt(result.serverLatencyMs.p50)}/${fmt(result.serverLatencyMs.p95)}/${fmt(result.serverLatencyMs.p99)} ms` +
      ` · client p99 ${result.clientLatencyMs.p99} ms`,
  );
  console.log(
    `  ${result.budget}: ${fmt(observed)} vs ${target} ms — ${verdict}` +
      ` · non-2xx ${result.non2xx} · 5xx ${result.serverErrors} · 429 ${result.rateLimited}`,
  );
  if (result.rateLimited > 0)
    console.log(
      "  ⚠ this run hit the rate limiter — the numbers measure the limiter, not the service." +
        " Restart the API with RATE_LIMIT_PER_MIN raised.",
    );
}

function fmt(value) {
  return value === null ? "–" : String(value);
}

const artifact = {
  label: LABEL,
  startedAt: started,
  finishedAt: new Date().toISOString(),
  api: API,
  durationSeconds: DURATION,
  connections: CONNECTIONS,
  budgets,
  scenarios: results,
};
const path = await writeArtifact(".perf", LABEL, "api.json", artifact);
console.log(`\nwrote ${path}`);
console.log("report-only: diff two labels to justify an optimisation; stress.mjs is the gate.");
console.log(
  `the firehose left rows behind — clean up with:\n` +
    // events AND outbox: under the default kafka transport every receipt
    // leaves an outbox row too (insert_id kept for dedup).
    `  psql "$DATABASE_URL" -c "delete from events where insert_id like '${EVENT_PREFIX}-%'; delete from outbox where insert_id like '${EVENT_PREFIX}-%'"`,
);
