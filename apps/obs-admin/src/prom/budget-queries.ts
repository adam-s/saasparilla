// One PromQL expression per budget id (05-obs-admin.md §5).
//
// The `satisfies` at the bottom is the enforcement the spec asks for: adding a
// budget to perf/budgets.json without giving it a query here is a COMPILE
// error, not a blank row nobody notices. The values rendered come from
// GET /api/perf/budgets at runtime — the import is for its keys only, so the
// board still reflects a budget file edited after the build.
//
// `{{range}}` is substituted with the selected window (e.g. `1h`) before the
// query runs, so a "max over the window" budget means what the window says.
import budgets from "@budgets"

export type BudgetQuery =
  | {
      kind: "promql"
      query: string
      /** Unit the expression yields — it must match the budget's own unit. */
      unit: "ms" | "seconds" | "ratio" | "count"
      note?: string
    }
  /** Only the offline scripts can measure it; the board says so rather than lying. */
  | { kind: "offline"; measuredBy: string }

type BudgetId = Exclude<keyof typeof budgets, "$comment">

/**
 * THE meaning of api.error_rate_5xx, shared by the budget row and the
 * Section-1 tile — review 3 found the same page showing 0% PASS on the row
 * and a red 0.004% on the tile, because only the row subtracted /ask's
 * documented 503 LLM_UNAVAILABLE (raised whenever the API runs without a
 * provider, which since M8 is what a stress run REQUIRES; stress.mjs makes the
 * same subtraction — grep askUnavailable). One budget id, one expression.
 *
 * `or vector(0)` on the numerator terms: zero 5xx is a NUMBER (0), not an
 * absence — without it a clean window renders "no data" and the budget never
 * passes. The denominator stays bare so that no traffic at all still reads
 * as "no data" rather than a flattering 0%.
 */
export const errorRate5xx = (window: string): string =>
  `((sum(rate(http_requests_total{status=~"5.."}[${window}])) or vector(0))` +
  ` - (sum(rate(http_requests_total{route="/ask",status="503"}[${window}])) or vector(0)))` +
  ` / sum(rate(http_requests_total[${window}]))`

export const BUDGET_QUERIES = {
  // {{range}}, not a [5m] literal, on every rate window below: review 3 found
  // three budgets reading "no data" ten minutes after the traffic stopped,
  // silently shrinking the board's "N of M passing" denominator — all-green
  // with a budget unmeasured, the exact failure the nodata state exists to
  // surface. The window picker now means what it says for every row.
  "api.query.warm.p95_ms": {
    kind: "promql",
    query:
      '1000 * histogram_quantile(0.95, sum by (le) (rate(query_duration_seconds_bucket{route="/query",outcome="warm"}[{{range}}])))',
    unit: "ms",
    note: "Cache-served /query requests only. Reading this off http_request_duration_seconds instead blends warm and cold, so the number tracks the caller's hit rate: 0.48 ms under a repeated-body flood, 124 ms under real dashboard traffic, same healthy process.",
  },
  "api.query.cold.p95_ms": {
    kind: "promql",
    // Was `offline` on the grounds that `fresh` is a body field, not a label.
    // True, but the wrong conclusion: what the budget needs is not "did the
    // caller ask for fresh" but "did the cache serve it", and query_duration_
    // seconds carries exactly that as a label. A ratcheted budget that
    // gated nothing now gates.
    query:
      '1000 * histogram_quantile(0.95, sum by (le) (rate(query_duration_seconds_bucket{route="/query",outcome="cold"}[{{range}}])))',
    unit: "ms",
  },
  "api.events.p99_ms": {
    kind: "promql",
    query:
      '1000 * histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{route="/events"}[{{range}}])))',
    unit: "ms",
  },
  "api.error_rate_5xx": {
    kind: "promql",
    query: errorRate5xx("{{range}}"),
    unit: "ratio",
  },
  "node.eventloop_lag.p99_ms": {
    kind: "promql",
    // _max_seconds, not _p99_seconds, and max_over_time, not the instant
    // value. prom-client RESETS this histogram on every collect, so each
    // scrape reports only "since the last scrape" and any extra scraper (a
    // verifier script, a curl) silently steals a window. Worse, a process
    // blocked 400 ms out of every 600 ms reports p99 11 ms while serving
    // load — the stall sits above the 99th percentile and disappears — but
    // _max_seconds reads 406 ms. max ≥ p99, so this can only be stricter
    // than the budget asks, never laxer.
    query: "1000 * max_over_time(nodejs_eventloop_lag_max_seconds[{{range}}])",
    unit: "ms",
  },
  "pg.pool.waiting.max": {
    kind: "promql",
    query: "max_over_time(pg_pool_waiting[{{range}}])",
    unit: "count",
  },
  "ingest.lag.max_s": {
    kind: "promql",
    query: "max_over_time(ingest_lag_seconds[{{range}}])",
    unit: "seconds",
  },
  "pipeline.event_to_pg.p95_s": {
    kind: "promql",
    // The scrubber's histogram, not a difference of two clocks at query time:
    // the journey crosses two processes and a topic, so only the consumer —
    // holding the relay's received_at header — can measure the whole of it.
    query:
      "histogram_quantile(0.95, sum by (le) (rate(pipeline_event_to_pg_seconds_bucket[{{range}}])))",
    unit: "seconds",
  },
  "queues.failed.max": {
    kind: "promql",
    // max_over_time like every other `.max` budget: the instant value missed a
    // job that failed and was retried or removed between two 15 s refreshes,
    // and left the window picker with no effect on a row whose id promises a
    // max over the window.
    query: "max(max_over_time(bullmq_jobs_failed[{{range}}]))",
    unit: "count",
  },
  "kafka.consumer_lag.max": {
    kind: "promql",
    // max_over_time like every other `.max` budget: a consumer that fell
    // 5,000 messages behind and caught up between two 15 s refreshes is
    // exactly the incident this row exists to show.
    query: "max(max_over_time(kafka_consumer_lag[{{range}}]))",
    unit: "count",
  },
  "web.dom_nodes.scale_50_to_5k": {
    kind: "offline",
    measuredBy: "scripts/ui-spec.mjs",
  },
  "web.script_ms.overview_1k_sessions": {
    kind: "offline",
    measuredBy: "scripts/ui-spec.mjs",
  },
} satisfies Record<BudgetId, BudgetQuery>

export const budgetQuery = (id: string): BudgetQuery | undefined =>
  (BUDGET_QUERIES as Record<string, BudgetQuery>)[id]

/** Every budget id known at build time — the board's expected row set. */
export const BUDGET_IDS = Object.keys(BUDGET_QUERIES)
