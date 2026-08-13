// The prom-client registry (observability.md §2). Direct prom-client, one
// registry we fully own — an auto-instrumentation layer we could not explain
// would defeat the purpose of the exercise.
//
// Module-level singleton on purpose: prom-client refuses a duplicate metric
// name, and the e2e suite boots several Nest apps in one process. That means
// counters ACCUMULATE across apps in a process, so every test asserts deltas.
//
// Gauges sampled from live objects (pool, queues, ingest watermark) pull at
// scrape time through a registered provider rather than being pushed on a
// timer: a stale push is indistinguishable from a healthy steady state, and
// when no provider is registered the sample is REMOVED instead of reading 0.
import { Registry, Counter, Gauge, Histogram, collectDefaultMetrics } from "prom-client";
import { BoundedLabel } from "./bounded-label.ts";

export const registry = new Registry();
collectDefaultMetrics({ register: registry });

/** Under 30 keeps the 06-verification cardinality assertion honest with slack. */
const MAX_ROUTE_LABELS = 24;
const MAX_EVENT_TYPE_LABELS = 24;

export const routeLabel = new BoundedLabel(MAX_ROUTE_LABELS, "other");
export const eventTypeLabel = new BoundedLabel(MAX_EVENT_TYPE_LABELS, "other");
/** Record types come out of transcript JSONL — i.e. from Claude Code, not us. */
export const recordTypeLabel = new BoundedLabel(MAX_EVENT_TYPE_LABELS, "other");

// ---------------------------------------------------------------- HTTP (RED)

export const httpDuration = new Histogram({
  name: "http_request_duration_seconds",
  help: "HTTP request duration by templated route",
  labelNames: ["route", "method", "status"],
  // 1 ms → 5 s. The low end is fine-grained because that is where this API
  // actually lives (a warm /query answers in ~2 ms): with a first bucket of
  // 5 ms every percentile printed as an interpolation inside it, so p50 and
  // p95 differed only by rounding. Anything past 5 s is already a failure.
  buckets: [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

export const httpRequests = new Counter({
  name: "http_requests_total",
  help: "HTTP requests by templated route, method and status",
  labelNames: ["route", "method", "status"],
  registers: [registry],
});

// -------------------------------------------------------------------- Ingest

export const ingestScanDuration = new Histogram({
  name: "ingest_scan_duration_seconds",
  help: "Duration of one transcript sweep",
  buckets: [0.05, 0.25, 1, 5, 15, 60, 300],
  registers: [registry],
});

export const ingestSessionsUpserted = new Counter({
  name: "ingest_sessions_upserted_total",
  help: "Sessions written by the scanner",
  registers: [registry],
});

export const ingestUnrecognized = new Counter({
  name: "ingest_unrecognized_records_total",
  help: "Transcript records the parser did not recognize — the schema-drift alarm",
  labelNames: ["record_type"],
  registers: [registry],
});

// ------------------------------------------------------------------- Events

export const eventsReceived = new Counter({
  name: "events_received_total",
  help: "Events accepted at /events and /hooks",
  labelNames: ["type"],
  registers: [registry],
});

export const eventsDeduped = new Counter({
  name: "events_deduped_total",
  help: "Events whose insertId was already stored (redelivery)",
  labelNames: ["type"],
  registers: [registry],
});

// -------------------------------------------------------------------- Cache

export const cacheHits = new Counter({
  name: "query_cache_hits_total",
  help: "Query cache hits by tier",
  labelNames: ["tier"],
  registers: [registry],
});

export const cacheMisses = new Counter({
  name: "query_cache_misses_total",
  help: "Query cache misses by tier",
  labelNames: ["tier"],
  registers: [registry],
});

/**
 * Server time for a read-through route, split by whether the cache served it.
 * `http_request_duration_seconds` cannot answer the warm-vs-cold budgets:
 * `fresh` is a body field, not a label, and a p95 over all /query traffic is
 * a blend whose value depends on the caller's hit rate — it read 0.48 ms
 * under a stress flood of one repeated body and 124 ms under real dashboard
 * traffic, from the same healthy process.
 */
export const queryDuration = new Histogram({
  name: "query_duration_seconds",
  help: "Read-through route server time by cache outcome",
  labelNames: ["route", "outcome"],
  buckets: [0.0005, 0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

export const rateLimited = new Counter({
  name: "rate_limited_total",
  help: "Requests rejected with 429",
  registers: [registry],
});

// ------------------------------------------------- Sampled-at-scrape gauges

export interface PoolSample {
  total: number;
  idle: number;
  waiting: number;
}
type PoolProvider = () => PoolSample;
let poolProvider: PoolProvider | null = null;
export const setPoolProvider = (provider: PoolProvider | null): void => {
  poolProvider = provider;
};

const poolGauge = (name: string, help: string, pick: (s: PoolSample) => number): Gauge =>
  new Gauge({
    name,
    help,
    registers: [registry],
    collect(): void {
      // no pool wired (CLI process, or shutdown): no sample beats a false 0
      if (poolProvider === null) this.remove();
      else this.set(pick(poolProvider()));
    },
  });

export const pgPoolTotal = poolGauge("pg_pool_total", "Postgres pool connections", (s) => s.total);
export const pgPoolIdle = poolGauge("pg_pool_idle", "Idle pool connections", (s) => s.idle);
export const pgPoolWaiting = poolGauge(
  "pg_pool_waiting",
  "Requests queued waiting for a pool connection",
  (s) => s.waiting,
);

export interface QueueSample {
  queue: string;
  waiting: number;
  active: number;
  failed: number;
}
type QueueProvider = () => Promise<QueueSample[]>;
let queueProvider: QueueProvider | null = null;
export const setQueueProvider = (provider: QueueProvider | null): void => {
  queueProvider = provider;
};

const queueGauge = (name: string, help: string, pick: (s: QueueSample) => number): Gauge =>
  new Gauge({
    name,
    help,
    labelNames: ["queue"],
    registers: [registry],
    async collect(): Promise<void> {
      this.reset();
      if (queueProvider === null) return;
      // Redis down must degrade the scrape, never fail it: a metrics endpoint
      // that 500s when a dependency blips takes every other metric with it.
      try {
        for (const sample of await queueProvider()) this.set({ queue: sample.queue }, pick(sample));
      } catch {
        /* no sample this scrape */
      }
    },
  });

export const bullmqWaiting = queueGauge("bullmq_jobs_waiting", "Jobs waiting per queue", (s) => s.waiting);
export const bullmqActive = queueGauge("bullmq_jobs_active", "Jobs active per queue", (s) => s.active);
export const bullmqFailed = queueGauge("bullmq_jobs_failed", "Jobs failed per queue", (s) => s.failed);

/**
 * now − newest ingested transcript mtime, computed at scrape time from a value
 * the scanner refreshes. Computing it here (rather than storing a lag number
 * at sweep time) is what makes an ingest that STOPPED show a rising line
 * instead of a frozen healthy one.
 */
let newestIngestedMtimeMs: number | null = null;
export const setNewestIngestedMtime = (ms: number | null): void => {
  if (ms === null) return; // never un-learn a watermark
  if (newestIngestedMtimeMs === null || ms > newestIngestedMtimeMs) newestIngestedMtimeMs = ms;
};
/** Test seam: the registry is a process singleton, so state must be resettable. */
export const clearNewestIngestedMtime = (): void => {
  newestIngestedMtimeMs = null;
};

export const ingestLag = new Gauge({
  name: "ingest_lag_seconds",
  help: "Seconds between now and the newest transcript mtime ingested",
  registers: [registry],
  collect(): void {
    if (newestIngestedMtimeMs === null) this.remove(); // nothing ingested yet ≠ zero lag
    else this.set(Math.max(0, (Date.now() - newestIngestedMtimeMs) / 1000));
  },
});


// ------------------------------------------------------------------- Kafka
//
// Owned by the API, not the scrubber, on purpose: "the scrubber is down" is
// exactly when its own /metrics stops answering, and a lag metric that
// disappears with its consumer cannot raise the alarm the drill needs.

export interface KafkaSample {
  /** Total committed-offset lag per topic the scrubber's group consumes. */
  lagByTopic: Record<string, number>;
  /** Messages currently retained on the dead-letter topic. */
  dltDepth: number;
}
type KafkaProvider = () => Promise<KafkaSample>;
let kafkaProvider: KafkaProvider | null = null;
export const setKafkaProvider = (provider: KafkaProvider | null): void => {
  kafkaProvider = provider;
};

export const kafkaConsumerLag = new Gauge({
  name: "kafka_consumer_lag",
  help: "Uncommitted messages behind the head, per topic, for the scrubber group",
  labelNames: ["topic"],
  registers: [registry],
  async collect(): Promise<void> {
    this.reset();
    if (kafkaProvider === null) return;
    // A broker outage removes the sample rather than reporting 0: "no lag"
    // and "no idea" are different facts, and only one of them is good news.
    try {
      const sample = await kafkaProvider();
      for (const [topic, lag] of Object.entries(sample.lagByTopic)) this.set({ topic }, lag);
    } catch {
      /* no sample this scrape */
    }
  },
});

export const dltDepth = new Gauge({
  name: "dlt_depth",
  help: "Messages parked on the dead-letter topic",
  registers: [registry],
  async collect(): Promise<void> {
    this.reset();
    if (kafkaProvider === null) return;
    try {
      this.set((await kafkaProvider()).dltDepth);
    } catch {
      /* no sample this scrape */
    }
  },
});

export const metricsText = (): Promise<string> => registry.metrics();
export const metricsContentType = (): string => registry.contentType;
