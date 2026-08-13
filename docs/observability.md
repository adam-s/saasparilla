# Observability — isolated stack, own dashboard, verifier tooling

Spec for three connected things: (1) an observability system **isolated from
the SaaS app but integrated with it**, (2) **our own admin metrics
dashboard**, hand-built, (3) the **verifier scripts + skills** that stress
and prove optimizations — the pattern ported from
`~/Projects/hnswered` (report-only tools + one asserting spec + skills that
orchestrate). Companion tracks: [kafka.md](kafka.md),
[airbyte-dagster.md](airbyte-dagster.md), [ci.md](ci.md).

## 1. Architecture — isolation via the pull model

```text
┌─ saasparilla (compose project "app") ─────────┐  ┌─ obs/ (compose project "obs") ──────┐
│ apps/api ──> /metrics (prom-client, :3001)    │  │ prometheus :9090 (scrapes api +     │
│ apps/web · services/scrubber ──> /metrics     │  │   scrubber) · grafana :3009         │
│ postgres · redis · redpanda                   │  │                                     │
└──────────────── shared external docker ───────┘  └─────────────────────────────────────┘
                  network "saas-obs"
apps/obs-admin (our hand-built dashboard) ──reads──> prometheus HTTP API (:9090)
```

- **Isolation is structural, not aspirational**: Prometheus *pulls* from
  `/metrics`, so the app has zero dependency on the obs stack — obs down
  means lost samples, never a broken app. Separate compose project
  (`obs/docker-compose.yml`), separate network membership, separate
  lifecycle (`pnpm obs:up` / `obs:down`).
- **Integration is one endpoint**: the API exposes `/metrics`; everything
  else lives on the obs side. The web app is scraped indirectly (its perf is
  verified by the frontend tooling in §4, not by Prometheus).
- This is the interview answer for "how do you add observability without
  coupling": pull-based scrape + a metrics endpoint is the whole contract.

## 2. Metrics catalog (`apps/api/src/common/metrics/`, prom-client)

Direct `prom-client` for v1 — a registry we fully understand beats an
auto-instrumentation layer we can't explain. (Scale-up path to name: the
OpenTelemetry SDK with a Prometheus exporter; and note the symmetry — this
API is *already* an OTLP receiver for Claude Code telemetry on one side, and
a Prometheus scrape target on the other. Drawing that diagram is a
system-design flex.)

| metric | type | labels | why it exists |
| --- | --- | --- | --- |
| `http_request_duration_seconds` | histogram | route, method, status | RED core; p95 budgets come from here |
| `http_requests_total` | counter | route, method, status | rate + error rate |
| `ingest_scan_duration_seconds` | histogram | — | scanner health |
| `ingest_sessions_upserted_total` | counter | — | ingest throughput |
| `ingest_unrecognized_records_total` | counter | record_type | **the transcript-drift alarm** (IMPLEMENTATION §2.1) |
| `ingest_lag_seconds` | gauge | — | now − newest transcript mtime ingested |
| `events_received_total` / `events_deduped_total` | counter | type | idempotency visibility |
| `query_cache_hits_total` / `query_cache_misses_total` | counter | tier | cache effectiveness; tier is `lru` or `redis` |
| `query_duration_seconds` | histogram | route, outcome | the ONLY source for the warm/cold p95 budgets — outcome is `warm` or `cold`; `http_request_duration_seconds` blends them and its value tracks the caller's hit rate, not the server |
| `rate_limited_total` | counter | — | 429 visibility |
| `pg_pool_{total,idle,waiting}` | gauge | — | resource management |
| `bullmq_jobs_{waiting,active,failed}` | gauge | queue | the job spine's health; failed>0 is a red tile |
| `kafka_consumer_lag` | gauge | topic | scrubber keeping up; the pipeline alarm |
| `dlt_depth` | gauge | — | poison messages parked |
| `scrubber_redactions_total` | counter | secret_type | the privacy pipeline visibly working (Python service exports its own `/metrics`; Prometheus scrapes both) |
| `pipeline_event_to_pg_seconds` | histogram | — | intake → row, the whole journey: the scrubber times it from the `received_at` header the relay stamps, because only the consumer is present at the end. Source for `pipeline.event_to_pg.p95_s` |
| `llm_requests_total` / `llm_tokens_total` | counter | feature | digest/ask cost visibility |
| `nodejs_eventloop_lag_seconds` + defaults | — | — | prom-client `collectDefaultMetrics` |

Rule: every metric here must appear on at least one dashboard panel or one
budget assertion — an unwatched metric is deleted.

## 3. Our own admin dashboard — `apps/obs-admin`

A second, small Vite React app (same TanStack + shadcn stack, separate port
**5174**, never linked from the SaaS UI) that speaks **PromQL** to
Prometheus's HTTP API (`/api/v1/query_range`). Hand-building a Grafana-lite
is the point: PromQL fluency + React practice in one artifact.

- Panels: RPS + error-rate tiles, p50/p95/p99 latency (from
  `histogram_quantile` over the duration histogram), ingest lag, cache
  hit-ratio, event-loop lag, pg pool saturation, plus the pipeline row —
  BullMQ queue depths/failures, Kafka consumer lag + DLT depth, scrubber
  redaction rate — one sparkline component (hand-drawn SVG, shared with
  the main app's FocusTimeSvg geometry). Full spec:
  [product/05-obs-admin.md](product/05-obs-admin.md).
- A **Budgets** page: renders §5's budget file against live PromQL values —
  green/red per budget. This page is what the verify skill screenshots.
- Grafana still runs in the obs stack with one provisioned-from-JSON
  dashboard mirroring these panels — the industry-standard counterpart, and
  a talking point on dashboards-as-code.

## 4. Verifier scripts (`scripts/`) — the hnswered pattern, three layers

Report-only tools print and save labeled artifacts for comparison;
**exactly one asserting layer per surface exits 1 on breach**; skills
orchestrate. Labels make before/after optimization comparable:
`--label=baseline` then `--label=after-memo`, diff the JSON.

| script | layer | surface | what it does |
| --- | --- | --- | --- |
| `scripts/snapshot.mjs` | report | frontend | Playwright screenshots of both apps in seeded states (empty / 50 / 5k sessions) × (narrow, wide) → `.snapshots/<label>/` + summary JSON |
| `scripts/perf-profile.mjs` | report | frontend | CDP profiling of dashboard at 1/10/100/1000 sessions: ScriptDuration, LayoutCount, RecalcStyleCount, DOM nodes, top hot functions → `.perf/<label>/results.json` |
| `scripts/api-bench.mjs` | report | backend | autocannon runs against seeded API: /query cold vs warm cache, /events firehose; latency histograms → `.perf/<label>/api.json` |
| `scripts/ui-spec.mjs` | **assert** | frontend | budgets: DOM nodes must NOT scale with session count beyond pagination (≤1.25× from 50→5k — hnswered's rule), loading/error/empty states render, zero console errors, sidebar geometry under a fully-expanded tree + collapsed icon rail (ui.md §Rendered-page invariants) |
| `scripts/stress.mjs` | **assert** | backend + system | the fan-out test: N workers hammer /query while the scanner ingests and Kafka consumes — asserts §5 budgets from `/metrics` deltas (event-loop lag, pool waiting, error rate, dedup correctness under concurrency) |
| `scripts/elt-acceptance.mjs` | **assert** | ELT (Airbyte + Dagster) | the §ELT acceptance block: `analytics.raw_*` present with no gaps below the sync's own watermark (a bare row-count equality fails against a LIVE app schema), a 7-partition backfill that re-runs to an identical hash, a deleted partition that re-materializes exactly, and mart-vs-`/query` equality on real data. `--mode public|analytics` is the gate's "either mode"; it refuses to compare unless the API buckets in UTC, because the mart's day is a UTC day |
| `scripts/pipeline-drills.mjs` | **assert** | Kafka pipeline | the failure drills (06-verification §Pipeline): journey ≤5 s, the flagship redaction, dedup, duplicate delivery, broker down → outbox drains, poison → DLT, scrubber down → `kafka_consumer_lag` rises, Postgres down → the consumer parks (nothing dead-letters) and every process survives the restart. Owns its own database, topics, Redis db and processes, and STOPS the broker and Postgres — which is why it is a script and not a test file. Each drill ends by health-checking every process that was alive; that sweep is what caught the API dying on a Postgres restart (M6) |

All runnable against local compose AND inside CI (same containers — see
[ci.md](ci.md)). Seeding uses `tools/seed.ts` fixtures, so runs are
deterministic and comparisons honest.

## 5. Budgets (`perf/budgets.json` — one file, three consumers)

Consumed by `stress.mjs`/`ui-spec.mjs` (assert), obs-admin Budgets page
(display), and CI (gate). **`perf/budgets.json` is authoritative** — the
block below is the spec's initial values, already ratcheted in M5 to the
measured basis (DECISIONS 2026-08-12: warm 50→5, cold 500→100, events
100→25). Ratcheted, never loosened silently:

```jsonc
{
  "api.query.warm.p95_ms": 50,
  "api.query.cold.p95_ms": 500,
  "api.events.p99_ms": 100,
  "api.error_rate_5xx": 0,          // 429s are correct behavior, 5xx never
  "node.eventloop_lag.p99_ms": 100,
  "pg.pool.waiting.max": 0,
  "web.dom_nodes.scale_50_to_5k": 1.25,
  "web.script_ms.overview_1k_sessions": 150
}
```

## 6. Skills (`.agents/skills/`, each SKILL.md ≤ 100 lines)

- **perf-verify** — the optimization loop: run report tools with
  `--label=baseline`, apply the change, rerun with a new label, diff, then
  run the asserting layer; report deltas + verdict. Refuses to conclude from
  a single run (variance rule: 3 runs, compare medians).
- **obs-verify** — audits the observability system itself: every §2 metric
  present at `/metrics` with expected labels, no unbounded-cardinality
  labels (route labels are templated paths, never raw URLs), Prometheus
  targets all `up`, budgets page agrees with a direct PromQL query.
- **stress-test** — orchestrates `stress.mjs` scenarios (read-heavy,
  ingest-heavy, mixed, rate-limit storm), collects `/metrics` snapshots
  before/after, writes a findings report with the failing budget named.

Skills follow [.agents/reference/anthropic-conventions.md](../.agents/reference/anthropic-conventions.md);
`.claude/skills` becomes a symlink to `.agents/skills` when the first one
lands.

## 7. Build order (phase 9 in IMPLEMENTATION.md)

1. `metrics.ts` + `/metrics` endpoint + the §2 catalog wired into existing
   services (one afternoon — the counters go where the code already is).
2. `obs/docker-compose.yml` (Prometheus + Grafana, shared external network,
   scrape config) + `pnpm obs:up`.
3. `api-bench.mjs` + `budgets.json` + first measured baselines.
4. `apps/obs-admin` (tiles → budgets page).
5. `stress.mjs` + `ui-spec.mjs` asserting layers; wire into CI.
6. Skills last — they orchestrate what now exists.

Done when: killing the obs stack changes nothing in the SaaS app; a
deliberate regression (e.g. drop the LRU) turns the Budgets page red and
makes `stress.mjs` exit 1; and the perf-verify skill can prove a real
optimization with labeled before/after artifacts.
