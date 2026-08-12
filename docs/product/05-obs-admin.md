# 05 — Observability admin app

`apps/obs-admin`, Vite dev port **5174**. A separate, deliberately small
React app — the hand-built Grafana-lite from
[../observability.md](../observability.md) §3. Same UI stack and token rules
as the main app ([../ui.md](../ui.md)); shares nothing at runtime with it
and is never linked from it.

Data source: **Prometheus HTTP API only** (`http://localhost:9090`, Vite
proxy `/prom` → `:9090`) — `/api/v1/query` and `/api/v1/query_range` —
plus `GET /api/perf/budgets` proxied to the API. The app speaks PromQL;
that is the point (PromQL fluency is the interview skill).

## Shell

Single page, no router. Header: title "saasparilla · obs", **window
picker** `15m · 1h · 6h · 24h` (default 1h), pause/resume auto-refresh
button, theme toggle. Auto-refresh: every **15 s** re-runs all queries
(paused state persists in memory only). `step` for range queries =
`window / 120`, min 5 s.

## Section 1 — Service tiles (top row, 6 stat tiles)

Each tile: label, big value, 30-sample sparkline (the shared hand-drawn SVG
`Sparkline` component — polyline + area fill, no library), and a
threshold-driven status ring (ok = `border`, warn = `chart-5`, breach =
`destructive`; thresholds from budgets where one exists, else static).

| tile | PromQL (over the window) |
| --- | --- |
| Requests/s | `sum(rate(http_requests_total[1m]))` |
| Error rate (5xx) | `sum(rate(http_requests_total{status=~"5.."}[5m])) / sum(rate(http_requests_total[5m]))` |
| p95 latency | `histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))` |
| Ingest lag | `ingest_lag_seconds` |
| Cache hit ratio | `sum(rate(query_cache_hits_total[5m])) / (sum(rate(query_cache_hits_total[5m])) + sum(rate(query_cache_misses_total[5m])))` |
| Event-loop lag p99 | `nodejs_eventloop_lag_p99_seconds` |

Null/NaN (no traffic) → "–" with a muted "no traffic in window" tooltip —
**never 0** (the empty-result-is-ambiguous rule).

## Section 2 — Latency chart

One line chart (shadcn/Recharts): p50 / p95 / p99 of
`http_request_duration_seconds` as three lines in a single-hue ramp
(`chart-2` at 100/70/40% opacity), X = time, Y = ms log scale toggle
(default linear). Route filter dropdown (label values of `route`) above it;
"all" default.

## Section 3 — Pipeline row (three panels)

- **Queues (BullMQ)**: grouped bars per queue (`ingest`, `post-process`,
  `outbox-relay`, `digest`) of waiting/active; **failed > 0 anywhere turns
  the panel `destructive`** with a count chip — the demo-script gate
  asserts this ends at zero.
- **Kafka**: `kafka_consumer_lag` line (scrubber keeping up) + `dlt_depth`
  as a step line; DLT > 0 gets a persistent caption "poison messages
  parked — inspect before replaying".
- **Scrubber**: `rate(scrubber_redactions_total[5m])` bars by
  `secret_type` — the privacy pipeline visibly doing its job; zero is the
  healthy norm, so the empty state reads "no redactions in window (good)".

## Section 4 — Resource row (three panels)

- **PG pool**: stacked area of `pg_pool_total` / `pg_pool_idle` /
  `pg_pool_waiting`; waiting > 0 tints the panel `destructive` at 10%.
- **Process**: RSS (`process_resident_memory_bytes`, MB) + heap used;
  two lines.
- **Ingest**: `rate(ingest_sessions_upserted_total[5m])` bars +
  `ingest_unrecognized_records_total` cumulative line — the line rising is
  the transcript-drift alarm; annotate it with a persistent caption:
  "rising = Claude Code schema drift → re-verify IMPLEMENTATION §2.1".

## Section 5 — Budgets

The red/green board. For each entry in `GET /api/perf/budgets`: row with
budget id, target value, **current measured value** (each budget id maps to
a PromQL expression in a single `budgetQueries.ts` file — adding a budget
without a query is a build error), pass/fail pill (`chart-2` "PASS" /
`destructive` "FAIL"), and a muted "n/a — needs bench run" state for
budgets only measurable by the offline scripts (`web.*` entries).
Board header shows "N of M passing". This page is what `obs-verify` and the
snapshot suite screenshot.

## Failure states

- Prometheus unreachable: full-page `Alert` — "Prometheus is not reachable
  at :9090. Is the obs stack up? `pnpm obs:up`" with retry. The app never
  white-screens.
- API unreachable (budgets only): the Budgets section shows its own error
  state; sections 1–4 keep working (they only need Prometheus).
- Query returning empty: per-tile "–" as above.

## Explicit non-goals

No alerting, no persistence of view state, no auth, no editing budgets from
the UI (budgets change only via git — that's the point), no Grafana iframe
embedding. Grafana still runs in the obs stack with one provisioned
dashboard mirroring sections 1–4 (`obs/grafana/dashboards/saasparilla.json`,
provisioned read-only) — it is the industry-standard counterpart, not part
of this app.
