// Every PromQL expression this app runs, in one file — the queries ARE the
// spec (05-obs-admin.md §1-4), and keeping them together is what makes the
// dashboard reviewable without opening a component.
import budgets from "@budgets"
import { errorRate5xx } from "./budget-queries"

export interface TileSpec {
  id: string
  label: string
  query: string
  /** Unit for the big number; "ratio" renders as a percentage. */
  unit: "rps" | "ratio" | "seconds" | "count"
  /** Thresholds are read as: ≤ warn is fine, > breach is red. */
  warn?: number
  breach?: number
  /** Set when the threshold comes from perf/budgets.json rather than a guess. */
  budget?: string
  help: string
}

/**
 * Breach threshold FROM the budget file, in the tile's own unit — 05-obs-admin
 * §1: "thresholds from budgets where one exists". Review 3 found the `budget`
 * field decorative: the p95 tile carried a hardcoded breach of 0.5 s, the
 * PRE-ratchet value of a budget that now reads 100 ms, so editing
 * perf/budgets.json changed nothing on any tile — a consumer silently exempt
 * from "ratchet, never loosen". Build-time values on purpose: tiles must keep
 * working when the API (and its GET /perf/budgets) is down.
 */
const breachFor = (id: keyof typeof budgets & string, unit: TileSpec["unit"]): number => {
  const value = budgets[id] as number
  return id.endsWith("_ms") && unit === "seconds" ? value / 1000 : value
}
const warnFor = (id: keyof typeof budgets & string, unit: TileSpec["unit"]): number =>
  breachFor(id, unit) / 2

export const TILES: TileSpec[] = [
  {
    id: "rps",
    label: "Requests/s",
    query: "sum(rate(http_requests_total[1m]))",
    unit: "rps",
    help: "Rate over the last minute, all routes.",
  },
  {
    id: "error_rate",
    label: "Error rate (5xx)",
    // The SAME expression the budget row runs (one budget id, one meaning) —
    // review 3 caught this tile red at 0.004% while the row directly below it
    // said 0% PASS, because only the row subtracted /ask's documented 503.
    query: errorRate5xx("5m"),
    unit: "ratio",
    warn: warnFor("api.error_rate_5xx", "ratio"),
    breach: breachFor("api.error_rate_5xx", "ratio"),
    budget: "api.error_rate_5xx",
    help: "429s are correct behaviour under load; 5xx never is. /ask's 503 LLM_UNAVAILABLE is excluded until M8 configures a provider.",
  },
  {
    id: "p95",
    label: "p95 latency",
    query:
      "histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))",
    unit: "seconds",
    // STATIC thresholds, and no `budget` — 05 §1 says "from budgets where one
    // exists, else static", and none exists for a blended all-route p95. It
    // used to borrow api.query.cold.p95_ms, which measures something else
    // entirely: 0.96 ms here against 9.87 ms on the budget row, same id, same
    // page. The blend is dominated by whichever route is busiest, so a cold
    // /query regression to 150 ms would fail the budget row while this tile
    // stayed green.
    warn: 0.05,
    breach: 0.5,
    help: "Across every route, so it is a blend — the per-route view is the chart below, and the /query budgets are on the Budgets board.",
  },
  {
    id: "ingest_lag",
    label: "Ingest lag",
    query: "ingest_lag_seconds",
    unit: "seconds",
    warn: warnFor("ingest.lag.max_s", "seconds"),
    breach: breachFor("ingest.lag.max_s", "seconds"),
    budget: "ingest.lag.max_s",
    help: "Now minus the newest transcript mtime ingested. No sample means nothing has been ingested yet.",
  },
  {
    id: "cache_hit_ratio",
    label: "Cache hit ratio",
    query:
      "sum(rate(query_cache_hits_total[5m])) / (sum(rate(query_cache_hits_total[5m])) + sum(rate(query_cache_misses_total[5m])))",
    unit: "ratio",
    help: "Across both tiers; an LRU hit never consults Redis.",
  },
  {
    id: "eventloop_p99",
    label: "Event-loop lag (max)",
    // _max_seconds, deviating from 05 §1's `nodejs_eventloop_lag_p99_seconds`
    // (logged in DECISIONS): prom-client resets the histogram every scrape, so
    // the p99 of a scrape-to-scrape window cannot exceed it and reads ~11 ms
    // through a 400 ms stall under load. This tile carries the budget's ring —
    // it must chart the series the budget is actually asserted from.
    query: "nodejs_eventloop_lag_max_seconds",
    unit: "seconds",
    warn: warnFor("node.eventloop_lag.p99_ms", "seconds"),
    breach: breachFor("node.eventloop_lag.p99_ms", "seconds"),
    budget: "node.eventloop_lag.p99_ms",
    help: "Worst event-loop stall since the last scrape. Rising lag means the API is CPU-bound, whatever the latency chart says.",
  },
]

/** Sparkline history for a tile: the same expression over the window. */
export const tileHistory = (tile: TileSpec): string => tile.query

const routeSelector = (route: string): string => (route === "all" ? "" : `{route="${route}"}`)

export const latencyQuantile = (q: number, route: string): string =>
  `histogram_quantile(${q}, sum by (le) (rate(http_request_duration_seconds_bucket${routeSelector(route)}[5m])))`

export interface PanelSeries {
  key: string
  label: string
  query: string
}

export const QUEUE_SERIES: PanelSeries[] = [
  { key: "waiting", label: "waiting", query: "bullmq_jobs_waiting" },
  { key: "active", label: "active", query: "bullmq_jobs_active" },
]
export const QUEUE_FAILED = "bullmq_jobs_failed"

export const KAFKA_SERIES: PanelSeries[] = [
  { key: "lag", label: "consumer lag", query: "kafka_consumer_lag" },
  { key: "dlt", label: "DLT depth", query: "dlt_depth" },
]

export const SCRUBBER_QUERY = "sum by (secret_type) (rate(scrubber_redactions_total[5m]))"

export const POOL_SERIES: PanelSeries[] = [
  { key: "total", label: "total", query: "pg_pool_total" },
  { key: "idle", label: "idle", query: "pg_pool_idle" },
  { key: "waiting", label: "waiting", query: "pg_pool_waiting" },
]
export const POOL_WAITING = "pg_pool_waiting"

export const PROCESS_SERIES: PanelSeries[] = [
  { key: "rss", label: "RSS", query: "process_resident_memory_bytes" },
  { key: "heap", label: "heap used", query: "nodejs_heap_size_used_bytes" },
]

// CPU is its own panel, not a third line on Process: cores and bytes cannot
// share a Y axis. rate(process_cpu_seconds_total) is "cores used" — 1.0 means
// one core saturated, the honest ceiling for a single-threaded event loop.
// Event-loop lag (top row) is the symptom; this is the cause.
export const CPU_SERIES: PanelSeries[] = [
  { key: "cpu", label: "cores used", query: "rate(process_cpu_seconds_total[1m])" },
]

export const INGEST_SERIES: PanelSeries[] = [
  {
    key: "upserted",
    label: "sessions upserted/s",
    query: "rate(ingest_sessions_upserted_total[5m])",
  },
  {
    key: "unrecognized",
    label: "unrecognized records",
    query: "sum(ingest_unrecognized_records_total)",
  },
]
