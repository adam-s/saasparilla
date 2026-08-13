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
      '1000 * histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{route="/query"}[5m])))',
    unit: "ms",
    note: "All /query requests. The cache serves the great majority, so this tracks the warm path; the cold path is the bench's job.",
  },
  "api.query.cold.p95_ms": {
    kind: "offline",
    // `fresh` is a request-body field, not a label, so no PromQL selector can
    // separate the cache-bypassing requests from the rest. Pretending
    // otherwise would put a confident number next to the wrong query.
    measuredBy: "scripts/api-bench.mjs (query.cold scenario)",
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
    query:
      '(sum(rate(http_requests_total{status=~"5.."}[5m])) or vector(0)) / sum(rate(http_requests_total[5m]))',
    unit: "ratio",
  },
  "node.eventloop_lag.p99_ms": {
    kind: "promql",
    query: "1000 * nodejs_eventloop_lag_p99_seconds",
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
    query: "max(bullmq_jobs_failed)",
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
