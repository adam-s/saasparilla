#!/usr/bin/env node
// stress — the ASSERTING backend layer (observability.md §4). Exits 1 on a
// breached budget. This is the gate; api-bench is the report.
//
// What it asserts, all from /metrics DELTAS across the run rather than from
// the load generator's own view (the client cannot see event-loop lag or pool
// saturation, and those are the numbers that explain a bad p99):
//   api.query.warm.p95_ms · api.events.p99_ms · api.error_rate_5xx
//   node.eventloop_lag.p99_ms · pg.pool.waiting.max
// plus dedup correctness under concurrency, which no budget covers: the same
// insertId fired from 10 workers at once must be accepted exactly once.
//
// The API must run with RATE_LIMIT_PER_MIN raised (the run would otherwise
// measure the limiter). The rate-limit storm scenario uses POST /ask, which
// carries its own fixed 10/min window, so it still exercises the limiter.
//
// Usage: node scripts/stress.mjs [--scenario all] [--duration 8] [--label run]
//                                [--api http://localhost:3001]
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
const LABEL = args.get("label") ?? "stress";
const DURATION = Number(args.get("duration") ?? 8);
const ONLY = args.get("scenario") ?? "all";

const JSON_HEADERS = { "content-type": "application/json" };
const RUN_AT = new Date().toISOString();
const PREFIX = `stress-${Date.now().toString(36)}`;

const QUERY_BODY = {
  metrics: ["tokens.total", "sessions.count"],
  groupBy: "project",
  timeDimension: { granularity: "week", start: "2026-01-01", end: "2026-12-31" },
};

const results = [];
const record = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : ` — ${detail}`}`);
};

const ms = (seconds) => (seconds === null ? null : Number((seconds * 1000).toFixed(2)));
const show = (value) => (value === null ? "no data" : String(value));

let eventCounter = 0;
const eventBody = (n) =>
  JSON.stringify({
    insertId: `${PREFIX}-${String(n).padStart(12, "0")}`,
    type: "toolUsed",
    occurredAt: RUN_AT,
    payload: { toolId: "stress" },
  });

/**
 * Poll /metrics during the run so transient damage is caught WHILE it happens.
 * Both sampled signals are destroyed by reading them after the load drains:
 *   pg_pool_waiting is a gauge — it shows a calm zero once the queue empties;
 *   the event-loop lag family is a histogram prom-client RESETS on every
 *   collect, so each value covers only "since the last scrape". Scraping at
 *   all (this sampler does, 4×/s) leaves the post-run scrape reporting an
 *   idle window — 11 ms whether the run served 600k requests or none.
 *
 * We sample _max_seconds, not _p99_seconds, for the budget named
 * node.eventloop_lag.p99_ms. Measured on a process deliberately blocked
 * 400 ms out of every 600 ms: idle it reports p99 403 ms, but under load the
 * window fills with fast samples and the same p99 reads 11 ms — the stall
 * falls above the 99th percentile and vanishes. _max_seconds reads 406 ms in
 * both. Since max ≥ p99 by definition, asserting max can never pass a run
 * whose p99 breached; it can only be stricter, which is the safe direction.
 *
 * The 1 s interval is the lag signal's, not the pool's: every scrape RESETS
 * the histogram, so scraping 4×/s chops the run into windows narrow enough
 * to fall between stalls — at 250 ms the same blocked process was caught by
 * 1 sample in 11, at 1 s by 6 of 6. The pool gauge would prefer the finer
 * cadence, but pool saturation under a sustained load lasts well over a
 * second, while a stall need not.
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

async function load(request, { connections = 10, duration = DURATION } = {}) {
  return autocannon({ url: API, connections, duration, requests: [request] });
}

const SCENARIOS = {
  "read-heavy": async () => {
    const request = {
      method: "POST",
      path: "/query",
      headers: JSON_HEADERS,
      body: JSON.stringify(QUERY_BODY),
    };
    const result = await load(request);
    return { result, budgets: ["api.query.warm.p95_ms"], route: "/query" };
  },

  // Every other scenario repeats one body and so measures the cache. This one
  // exists to make api.query.cold.p95_ms gate something: without it the budget
  // was ratcheted 500→100 while no asserting layer read it at all.
  //
  // `fresh: true` (the body field api-bench's cold scenario uses), not distinct
  // bodies: Redis holds every answer for 300 s, so cache-busting by varying the
  // window only stays cold until each variant has been seen once. Measured —
  // 784 distinct windows over a 65 k-request run produced 784 cold
  // observations and 64 k warm ones, i.e. a "cold" scenario that was 98.8 %
  // cache hits. `fresh` skips the read by construction, every request.
  "cold-heavy": async () => {
    const request = {
      method: "POST",
      path: "/query",
      headers: JSON_HEADERS,
      body: JSON.stringify({ ...QUERY_BODY, fresh: true }),
    };
    const result = await load(request);
    return { result, budgets: ["api.query.cold.p95_ms"], route: "/query" };
  },

  "ingest-heavy": async () => {
    const request = {
      method: "POST",
      path: "/events",
      headers: JSON_HEADERS,
      body: eventBody(0),
      // fixed-width ids: autocannon keeps the content-length from the initial
      // body, so a generated body of a different length hangs the connection
      setupRequest: (request) => {
        request.body = eventBody(++eventCounter);
        return request;
      },
    };
    const result = await load(request);
    return { result, budgets: ["api.events.p99_ms"], route: "/events" };
  },

  mixed: async () => {
    const result = await load(
      {
        method: "POST",
        path: "/query",
        headers: JSON_HEADERS,
        body: JSON.stringify(QUERY_BODY),
      },
      { connections: 6 }
    );
    // the second half of "mixed" is the sweep the API runs on its own schedule
    // plus the events stream below; both land in the same window
    const events = await load(
      {
        method: "POST",
        path: "/events",
        headers: JSON_HEADERS,
        body: eventBody(0),
        setupRequest: (request) => {
          request.body = eventBody(++eventCounter);
          return request;
        },
      },
      { connections: 4, duration: Math.max(2, Math.floor(DURATION / 2)) }
    );
    return {
      result,
      extra: events,
      budgets: ["api.query.warm.p95_ms", "api.events.p99_ms"],
      route: "/query",
    };
  },

  "rate-limit-storm": async () => {
    // /ask keeps its own 10/min window whatever RATE_LIMIT_PER_MIN says, so
    // the limiter is still testable during a run tuned for load.
    const result = await load(
      {
        method: "POST",
        path: "/ask",
        headers: JSON_HEADERS,
        body: JSON.stringify({ question: "how many sessions this week?" }),
      },
      { connections: 4, duration: Math.max(2, Math.floor(DURATION / 2)) }
    );
    return { result, budgets: [], route: "/ask", storm: true };
  },
};

/** The same insertId from N workers at once: exactly one may be accepted. */
async function assertDedupUnderConcurrency(workers = 10) {
  const body = JSON.stringify({
    insertId: `${PREFIX}-dedup`,
    type: "toolUsed",
    occurredAt: RUN_AT,
    payload: { toolId: "stress" },
  });
  const responses = await Promise.all(
    Array.from({ length: workers }, () =>
      fetch(`${API}/events`, { method: "POST", headers: JSON_HEADERS, body })
        .then(async (res) => ({ status: res.status, body: await res.json() }))
        .catch((error) => ({ status: 0, body: { error: String(error) } }))
    )
  );
  const accepted = responses.filter((r) => r.status === 202 && r.body.deduped === false).length;
  const deduped = responses.filter((r) => r.status === 202 && r.body.deduped === true).length;
  // Name the stray statuses: "10 other" once hid that every probe was 429'd.
  const strays = responses.filter((r) => r.status !== 202);
  const byStatus = [...new Set(strays.map((r) => r.status))]
    .map((s) => `${strays.filter((r) => r.status === s).length} × ${s === 0 ? "network error" : s}`)
    .join(", ");
  record(
    `the same insertId from ${workers} workers is accepted exactly once`,
    accepted === 1 && deduped === workers - 1,
    `${accepted} accepted, ${deduped} deduped, ${strays.length} other${strays.length ? ` (${byStatus})` : ""}`
  );
  return { accepted, deduped };
}

const budgets = await loadBudgets();

const probe = await fetch(`${API}/metrics`).catch(() => null);
if (probe === null || !probe.ok) {
  console.error(
    `stress: ${API}/metrics is not answering 200 — start an API built from HEAD with RATE_LIMIT_PER_MIN raised.`
  );
  process.exit(1);
}

const names = ONLY === "all" ? Object.keys(SCENARIOS) : [ONLY];
for (const name of names)
  if (SCENARIOS[name] === undefined) {
    console.error(`stress: unknown scenario '${name}' — one of ${Object.keys(SCENARIOS).join(", ")}`);
    process.exit(2);
  }

// Since M8's /ask calls a model, the rate-limit storm is only safe against a
// server with no provider. Ten admitted asks per minute is twenty `claude`
// invocations — plan spend, minutes of wall clock, and a "load test" measuring
// a subprocess. Refused rather than throttled: the operator picks how the API
// starts, and this says exactly what to change.
if (names.includes("rate-limit-storm")) {
  const features = await fetch(`${API}/metadata/features`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  if (features === null) {
    console.error(`stress: ${API}/metadata/features did not answer — cannot tell if /ask is live.`);
    process.exit(1);
  }
  if (features.llm === true) {
    console.error(
      `stress: the API has a live LLM provider ('${features.llmProvider}'), and the ` +
        "rate-limit-storm scenario floods POST /ask. Restart it with LLM_PROVIDER=none, " +
        "or run --scenario without rate-limit-storm."
    );
    process.exit(1);
  }
}

const report = { label: LABEL, api: API, startedAt: RUN_AT, durationSeconds: DURATION, scenarios: [] };

for (const name of names) {
  console.log(`\n▸ ${name}`);
  const before = await scrape(API);
  const sampler = sampleDuringRun();
  const { result, extra, budgets: budgetIds, route, storm } = await SCENARIOS[name]();
  const { poolMax: poolWaitingMax, lagMaxMs, samples: lagSamples } = await sampler.stop();
  const after = await scrape(API);

  const routeMatch = { route: route.replace(/\//g, "\\/") };
  const requests = result.requests.total + (extra?.requests.total ?? 0);
  const observed = {
    requests,
    throughputPerSec: Number(result.requests.average.toFixed(1)),
    // The warm budget reads query_duration_seconds{outcome="warm"}, not the
    // blended HTTP histogram: every scenario here repeats one body, so a
    // /query p95 over ALL requests is ~100 % cache hits and would report a
    // flattering number that real traffic never sees.
    p95Ms: ms(
      windowQuantile(before, after, "query_duration_seconds", 0.95, {
        ...routeMatch,
        outcome: "warm",
      })
    ),
    coldP95Ms: ms(
      windowQuantile(before, after, "query_duration_seconds", 0.95, {
        ...routeMatch,
        outcome: "cold",
      })
    ),
    httpP95Ms: ms(windowQuantile(before, after, "http_request_duration_seconds", 0.95, routeMatch)),
    p99Ms: ms(windowQuantile(before, after, "http_request_duration_seconds", 0.99, routeMatch)),
    eventsP99Ms: ms(
      windowQuantile(before, after, "http_request_duration_seconds", 0.99, {
        route: "\\/events",
      })
    ),
    serverErrors: delta(before, after, "http_requests_total", { status: "5.." }),
    // 503 LLM_UNAVAILABLE from /ask is a documented answer, not a fault. Since
    // M8 it is also GUARANTEED rather than incidental: the preflight above
    // refuses to storm an API that has a provider, so every /ask in a stress
    // run is a no-provider 503 by construction. Counted separately and named
    // in the output rather than quietly folded into the error rate.
    askUnavailable: delta(before, after, "http_requests_total", {
      route: "\\/ask",
      status: "503",
    }),
    totalRequests: delta(before, after, "http_requests_total", { status: ".*" }),
    rateLimited: delta(before, after, "rate_limited_total"),
    // Worst window observed DURING the run, not the idle window after it (see
    // sampleDuringRun) — the post-run scrape alone reads 11 ms regardless. The
    // `after` scrape is folded in because it owns the last partial window,
    // which no sample covers; a stall landing there would otherwise be
    // invisible here while the board's max_over_time still sees it.
    eventLoopLagP99Ms: (() => {
      const tail = ms(gauge(after, "nodejs_eventloop_lag_max_seconds"));
      if (lagMaxMs === null) return tail;
      return tail === null ? lagMaxMs : Math.max(lagMaxMs, tail);
    })(),
    eventLoopLagSamples: lagSamples,
    poolWaitingMax,
    cacheHits: delta(before, after, "query_cache_hits_total"),
    cacheMisses: delta(before, after, "query_cache_misses_total"),
  };

  record(`${name}: the load actually ran`, requests > 0, `${requests} requests`);

  // A throttled run measures the limiter, not the API (a 100k/min raise once
  // let a full run pass 22/23 with 263k × 429 on /events). Outside the storm,
  // a single 429 invalidates every number this scenario just produced.
  if (storm !== true)
    record(
      `${name}: the limiter stayed out of the run`,
      observed.rateLimited === 0,
      `${observed.rateLimited} × 429 — restart the API with RATE_LIMIT_PER_MIN above the whole run's request count`
    );

  // Budgets that apply to every scenario.
  const faults = observed.serverErrors - observed.askUnavailable;
  const errorRate = observed.totalRequests > 0 ? faults / observed.totalRequests : 0;
  record(
    `${name}: api.error_rate_5xx ≤ ${budgets["api.error_rate_5xx"]}`,
    errorRate <= budgets["api.error_rate_5xx"],
    `${faults} of ${observed.totalRequests} responses were faults` +
      (observed.askUnavailable > 0
        ? ` (excluding ${observed.askUnavailable} × 503 LLM_UNAVAILABLE from /ask — the run requires LLM_PROVIDER=none)`
        : "")
  );
  record(
    `${name}: node.eventloop_lag.p99_ms ≤ ${budgets["node.eventloop_lag.p99_ms"]}`,
    observed.eventLoopLagP99Ms !== null &&
      observed.eventLoopLagP99Ms <= budgets["node.eventloop_lag.p99_ms"],
    `worst ${show(observed.eventLoopLagP99Ms)} ms (max lag, the conservative` +
      ` bound on p99) across ${lagSamples} in-run samples`
  );
  record(
    `${name}: pg.pool.waiting.max ≤ ${budgets["pg.pool.waiting.max"]}`,
    poolWaitingMax <= budgets["pg.pool.waiting.max"],
    `peak ${poolWaitingMax} waiting (sampled during the run)`
  );

  const BUDGET_SOURCE = {
    "api.events.p99_ms": "eventsP99Ms",
    "api.query.warm.p95_ms": "p95Ms",
    "api.query.cold.p95_ms": "coldP95Ms",
  };
  for (const id of budgetIds) {
    const value = observed[BUDGET_SOURCE[id]];
    record(
      `${name}: ${id} ≤ ${budgets[id]}`,
      value !== null && value <= budgets[id],
      `${show(value)} ms`
    );
  }

  if (storm === true) {
    record(
      `${name}: the limiter answered 429 rather than failing`,
      observed.rateLimited > 0 && faults === 0,
      `${observed.rateLimited} × 429, ${faults} × fault, ${observed.askUnavailable} × 503 (expected)`
    );
    // Not an equality: requests counted server-side whose response the client
    // never tallied (the run ends with connections in flight) make an exact
    // match flaky. One per connection is the honest tolerance.
    const client429 = result["4xx"] ?? 0;
    const drift = Math.abs(observed.rateLimited - client429);
    record(
      `${name}: rate_limited_total matches the 429s the client saw`,
      drift <= 10,
      `metric ${observed.rateLimited} vs client ${client429} (drift ${drift}, in-flight tolerance 10)`
    );
  }

  report.scenarios.push({ name, ...observed });
}

report.dedup = await assertDedupUnderConcurrency();
report.finishedAt = new Date().toISOString();
report.budgets = budgets;

const failed = results.filter((r) => !r.ok);
report.passed = results.length - failed.length;
report.failed = failed.length;
const path = await writeArtifact(".perf", LABEL, "stress.json", report);

console.log(`\n${results.length - failed.length}/${results.length} checks passed · wrote ${path}`);
console.log(
  // Both tables: kafka is the default transport, so every receipt also left
  // an outbox row (payload cleared, insert_id kept for dedup) — events alone
  // was the pre-M6 shape.
  `clean up with: psql "$DATABASE_URL" -c "delete from events where insert_id like '${PREFIX}-%'; delete from outbox where insert_id like '${PREFIX}-%'"`
);
process.exit(failed.length === 0 ? 0 : 1);
