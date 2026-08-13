// Every PromQL expression this app runs, in one file — the queries ARE the
// spec (05-obs-admin.md §1-4), and keeping them together is what makes the
// dashboard reviewable without opening a component.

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
    // `or vector(0)` on the NUMERATOR only. Without it, a window with zero 5xx
    // returns no series at all and the tile renders "–" — so a perfectly
    // healthy service looks unmeasured. With it on the denominator too, a
    // window with no traffic would divide by zero and report 0% errors, which
    // is the opposite lie. This way: no traffic → "–", traffic with no
    // errors → 0%.
    query:
      '(sum(rate(http_requests_total{status=~"5.."}[5m])) or vector(0)) / sum(rate(http_requests_total[5m]))',
    unit: "ratio",
    warn: 0,
    breach: 0,
    budget: "api.error_rate_5xx",
    help: "429s are correct behaviour under load; 5xx never is.",
  },
  {
    id: "p95",
    label: "p95 latency",
    query:
      "histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))",
    unit: "seconds",
    warn: 0.05,
    breach: 0.5,
    budget: "api.query.cold.p95_ms",
    help: "Across every route — the per-route view is the chart below.",
  },
  {
    id: "ingest_lag",
    label: "Ingest lag",
    query: "ingest_lag_seconds",
    unit: "seconds",
    warn: 60,
    breach: 120,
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
    label: "Event-loop lag p99",
    query: "nodejs_eventloop_lag_p99_seconds",
    unit: "seconds",
    warn: 0.05,
    breach: 0.1,
    budget: "node.eventloop_lag.p99_ms",
    help: "Rising lag means the API is CPU-bound, whatever the latency chart says.",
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
