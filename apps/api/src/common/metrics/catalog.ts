// The metric catalog of observability.md §2, machine-readable.
//
// Two things read this file: registry.ts (which must define every `live` entry
// this process owns) and catalog.test.ts (which parses the §2 table out of the
// doc and asserts the two agree, name for name and label for label). A metric
// added to one and not the other is a test failure, in both directions.
//
// `pending` entries are declared but deliberately NOT registered: a gauge that
// reads 0 because nothing produces it yet ("kafka lag: 0") is a lie, and the
// empty-result-is-ambiguous rule applies to /metrics exactly as it does to a
// dashboard tile. Each pending entry names the milestone that turns it live.

export type MetricType = "counter" | "gauge" | "histogram";
export type MetricOwner = "api" | "scrubber";

export interface CatalogEntry {
  name: string;
  type: MetricType;
  /** Label names, in the order §2 lists them. Empty = unlabeled. */
  labels: string[];
  owner: MetricOwner;
  /** `pending` entries carry the milestone that will produce them. */
  status: "live" | "pending";
  pendingUntil?: "M6" | "M8";
  /**
   * Sibling series a dashboard may watch INSTEAD of this name — prom-client's
   * event-loop family exports the summary as `_p99_seconds`, and a panel
   * charting the p99 is watching this metric by any sane reading.
   */
  alias?: string[];
}

export const METRIC_CATALOG: CatalogEntry[] = [
  { name: "http_request_duration_seconds", type: "histogram", labels: ["route", "method", "status"], owner: "api", status: "live" },
  { name: "http_requests_total", type: "counter", labels: ["route", "method", "status"], owner: "api", status: "live" },
  { name: "ingest_scan_duration_seconds", type: "histogram", labels: [], owner: "api", status: "live" },
  { name: "ingest_sessions_upserted_total", type: "counter", labels: [], owner: "api", status: "live" },
  { name: "ingest_unrecognized_records_total", type: "counter", labels: ["record_type"], owner: "api", status: "live" },
  { name: "ingest_lag_seconds", type: "gauge", labels: [], owner: "api", status: "live" },
  { name: "events_received_total", type: "counter", labels: ["type"], owner: "api", status: "live" },
  { name: "events_deduped_total", type: "counter", labels: ["type"], owner: "api", status: "live" },
  { name: "query_cache_hits_total", type: "counter", labels: ["tier"], owner: "api", status: "live" },
  { name: "query_cache_misses_total", type: "counter", labels: ["tier"], owner: "api", status: "live" },
  { name: "query_duration_seconds", type: "histogram", labels: ["route", "outcome"], owner: "api", status: "live" },
  { name: "rate_limited_total", type: "counter", labels: [], owner: "api", status: "live" },
  { name: "pg_pool_total", type: "gauge", labels: [], owner: "api", status: "live" },
  { name: "pg_pool_idle", type: "gauge", labels: [], owner: "api", status: "live" },
  { name: "pg_pool_waiting", type: "gauge", labels: [], owner: "api", status: "live" },
  { name: "bullmq_jobs_waiting", type: "gauge", labels: ["queue"], owner: "api", status: "live" },
  { name: "bullmq_jobs_active", type: "gauge", labels: ["queue"], owner: "api", status: "live" },
  { name: "bullmq_jobs_failed", type: "gauge", labels: ["queue"], owner: "api", status: "live" },
  { name: "kafka_consumer_lag", type: "gauge", labels: ["topic"], owner: "api", status: "live" },
  { name: "dlt_depth", type: "gauge", labels: [], owner: "api", status: "live" },
  { name: "scrubber_redactions_total", type: "counter", labels: ["secret_type"], owner: "scrubber", status: "live" },
  { name: "pipeline_event_to_pg_seconds", type: "histogram", labels: [], owner: "scrubber", status: "live" },
  { name: "llm_requests_total", type: "counter", labels: ["feature"], owner: "api", status: "pending", pendingUntil: "M8" },
  { name: "llm_tokens_total", type: "counter", labels: ["feature"], owner: "api", status: "pending", pendingUntil: "M8" },
  // prom-client's collectDefaultMetrics family; only the one §2 names is listed
  {
    name: "nodejs_eventloop_lag_seconds",
    type: "gauge",
    labels: [],
    owner: "api",
    status: "live",
    // _max_seconds earns its place next to _p99_seconds: it is what
    // node.eventloop_lag.p99_ms is actually asserted and charted from, because
    // the p99 of a per-scrape window hides a stall under load (DECISIONS
    // 2026-08-12 M5 review). Listed so the enumeration covers it — otherwise
    // prom-client dropping it would make the budget row read "no data" and
    // quietly leave the denominator of "N of M passing".
    alias: ["nodejs_eventloop_lag_p99_seconds", "nodejs_eventloop_lag_max_seconds"],
  },
];

/** Entries this API process must expose at /metrics right now. */
export const liveApiMetrics = (): CatalogEntry[] =>
  METRIC_CATALOG.filter((m) => m.owner === "api" && m.status === "live");
