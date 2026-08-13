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
  /** The producing metric does not exist yet; the milestone is named. */
  | { kind: "pending"; milestone: "M6" }

type BudgetId = Exclude<keyof typeof budgets, "$comment">

export const BUDGET_QUERIES = {
  "api.query.warm.p95_ms": {
    kind: "promql",
    query:
      '1000 * histogram_quantile(0.95, sum by (le) (rate(query_duration_seconds_bucket{route="/query",outcome="warm"}[5m])))',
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
      '1000 * histogram_quantile(0.95, sum by (le) (rate(query_duration_seconds_bucket{route="/query",outcome="cold"}[5m])))',
    unit: "ms",
  },
  "api.events.p99_ms": {
    kind: "promql",
    query:
      '1000 * histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{route="/events"}[5m])))',
    unit: "ms",
  },
  "api.error_rate_5xx": {
    kind: "promql",
    // `or vector(0)` on the numerator: zero 5xx is a NUMBER (0), not an
    // absence — without it a clean window renders "no data" and the budget
    // never passes. The denominator stays bare so that no traffic at all
    // still reads as "no data" rather than a flattering 0%.
    //
    // /ask's 503 LLM_UNAVAILABLE is subtracted for the same reason
    // stress.mjs subtracts it: no provider is configured until M8, so it is
    // a documented answer rather than a fault. One budget id must not mean
    // two different things to its two consumers — before this, a stress run
    // turned the board red while stress itself reported 0 faults. When M8
    // lands, this term goes to zero on its own (grep askUnavailable).
    query:
      '((sum(rate(http_requests_total{status=~"5.."}[5m])) or vector(0))' +
      ' - (sum(rate(http_requests_total{route="/ask",status="503"}[5m])) or vector(0)))' +
      " / sum(rate(http_requests_total[5m]))",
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
  "pipeline.event_to_pg.p95_s": { kind: "pending", milestone: "M6" },
  "queues.failed.max": {
    kind: "promql",
    // max_over_time like every other `.max` budget: the instant value missed a
    // job that failed and was retried or removed between two 15 s refreshes,
    // and left the window picker with no effect on a row whose id promises a
    // max over the window.
    query: "max(max_over_time(bullmq_jobs_failed[{{range}}]))",
    unit: "count",
  },
  "kafka.consumer_lag.max": { kind: "pending", milestone: "M6" },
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
