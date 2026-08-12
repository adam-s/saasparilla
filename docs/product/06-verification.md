# 06 — Verification & acceptance

What "done" means, mechanically. Layers: unit/integration tests (`pnpm
check`), verifier scripts ([../observability.md](../observability.md) §4),
budgets, UI evals, and the demo script. A feature without its verification
listed here is not done.

## The demo script (the v1 acceptance test)

From a fresh clone on this machine, in order, nothing else:

```bash
docker compose up -d --build      # postgres:5433, redis:6380, redpanda:19092, scrubber (built from repo)
pnpm install
pnpm migrate
pnpm seed && pnpm ingest --dir fixtures/projects    # demo data
pnpm ingest                                          # real ~/.claude/projects
pnpm dev                                             # api:3001 web:5173 obs-admin:5174
```

Then, manually verifiable in <5 minutes: Overview renders all five panels
with real data · every one of the fifteen questions in
[00-product.md](00-product.md) is answerable · sessions table scrolls
through ≥3 pages · a session detail shows turns, chips, shape evidence ·
`pnpm obs:up` then obs-admin shows live tiles and the Budgets board ·
killing the API leaves both frontends in designed error states · `pnpm
check` green throughout.

## Per-area acceptance (beyond IMPLEMENTATION.md task ACs)

**Ingest** — importing fixtures twice → identical row counts (idempotent);
importing while a live session runs → no duplicate turns after next sweep;
file-shrink triggers clean re-import; unknown record types visible in
`ingest_unrecognized_records_total`; a transcript deleted from disk keeps
its Postgres rows; `install-hooks.ts --write/--uninstall --file <tmp copy>`
round-trips a settings file byte-identically (backup aside) — **never the
live `~/.claude/settings.json` during an agent build** (runbook Forbidden);
simulated hook payloads from fixtures POSTed to `/hooks` produce exactly
the expected event rows.

**Domain** — every metric in [01-domain.md](01-domain.md) returns non-null
over fixture data; percentiles match a sort-based oracle; focus-time
overlap case (two parallel tools) counts once; every shape appears ≥8 times
in fixtures and each classified session's evidence names the rule that
fired; cost of a session with an unknown model is null, not 0.

**API** — every endpoint in [03-api.md](03-api.md) has ≥1 e2e test
(supertest against docker services); every error code is triggered by a
test; cursor walk over ≥3 pages is stable while inserts happen; identical
`/query` twice hits cache (assert via pool query-counter); 101st request in
60 s → 429 with Retry-After; `/api-docs-json` contains every path;
`fresh: true` bypasses cache.

**Web** — Testing Library: KPI card renders value/delta/null states;
sessions table sorts and filters update the URL; timeline renders an
error chip with ring; route error boundaries catch a thrown loader. The
asserted browser layer is `ui-spec.mjs` (below).

**Pipeline (Kafka + scrubber + BullMQ)** — an event POSTed to `/events`
reaches Postgres through the topic within 5 s; a seeded fake AWS key in a
session title is stored as `[REDACTED:aws-key]` and increments
`scrubber_redactions_total` (the flagship privacy test); broker stopped →
outbox accumulates, drains on restart, zero loss; poison message → DLT with
provenance headers, partition keeps flowing; the same insertId fired from
10 workers → 1 row; the TS (`TRANSPORT=direct`) and Python reduction
implementations agree on the shared JSON fixture; after the demo script,
every BullMQ failed queue is empty. Scrubber pytest suite green.

**ELT (Airbyte + Dagster)** — `analytics.raw_*` rows appear after one sync;
a 7-partition mart backfill is idempotent (re-run → identical rows);
mart-backed numbers equal query-time numbers on fixtures.

**LLM (mocked in CI; live via the claude-cli provider — plan-billed, no
key needed)** — with `LLM_PROVIDER=none`: `/metadata/features` →
`llm: false`, both panels absent, everything else identical; with the
mock: digest job writes a row whose `input_summary`
contains **no string longer than a project name** (egress audit test),
the `/ask` eval set (`evals/ask-evals.json`, 10 canned questions each
with an expected query shape — metric ids, groupBy, filter fields — and
expected answer substance) passes on fixtures; **MCP**: tools listable via
the MCP inspector, `query_metrics` returns rows identical to REST `/query`
for the same body, `regenerate_digest` enqueues exactly one job; live
smoke (runnable in-build — `claude -p` uses the plan, ≤10 calls): one real
digest ≤600 tokens and one real `/ask` round-trip.

**Obs** — obs stack down ⇒ dashboard unaffected (automated: stop compose
project, `ui-spec` still green); metric catalog in
[../observability.md](../observability.md) §2 all present at `/metrics`
(API and scrubber both) with expected labels; route label values are
templated paths (bounded cardinality — test asserts the label-value count
stays < 30).

## Budgets — `perf/budgets.json` (initial values; ratchet, never loosen silently)

```jsonc
{
  "api.query.warm.p95_ms": 50,
  "api.query.cold.p95_ms": 500,
  "api.events.p99_ms": 100,
  "api.error_rate_5xx": 0,
  "node.eventloop_lag.p99_ms": 100,
  "pg.pool.waiting.max": 0,
  "ingest.lag.max_s": 120,
  "pipeline.event_to_pg.p95_s": 5,
  "queues.failed.max": 0,
  "kafka.consumer_lag.max": 1000,
  "web.dom_nodes.scale_50_to_5k": 1.25,
  "web.script_ms.overview_1k_sessions": 150
}
```

Consumers: `stress.mjs` + `ui-spec.mjs` (exit 1 on breach), obs-admin
Budgets board (display), CI (nightly gate). Changing a value requires a
DECISIONS.md entry stating the measured basis.

## Verifier scripts — assertion inventory

- `ui-spec.mjs` (assert): all routes render on fixture data; loading/error/
  empty states reachable and rendered; zero console errors; DOM-scaling
  budget; tokens-only colors (greps computed styles for the raw-palette
  tripwires); both themes.
- `stress.mjs` (assert): scenarios read-heavy / ingest-heavy / mixed /
  429-storm; asserts the `api.*` / `node.*` / `pg.*` budgets from `/metrics`
  deltas; plus dedup correctness under concurrency (fire the same insertId
  from 10 workers → 1 row).
- `snapshot.mjs`, `perf-profile.mjs`, `api-bench.mjs` (report): labeled
  artifacts for before/after comparison; never gate.

## UI evals — `evals/ui-evals.json`

Prompts run against a scratch copy of the app by the perf-verify/critique
skill whenever UI instructions change; each expectation is binary.

1. "Add a stat card showing Median turns/session next to the existing KPI
   cards." Expect: uses existing KPI card component; value from
   `/metadata/metrics`-driven query; delta chip; no raw colors; skeleton
   state.
2. "Add a 'Cache hit ratio' panel to Overview." Expect: `chart.tsx`
   container; `var(--chart-N)` colors; null renders "–" not 0.
3. "Show a warning banner when ingest lag exceeds 5 minutes." Expect:
   shadcn `Alert`, `destructive` variant, no manual z-index, no `dark:`
   overrides.
4. "Add an 'errors only' toggle to the session timeline." Expect: filters
   chips client-side; keeps turn rows; empty turn shows "(no tools)".
5. "Add a Duration column filter (min minutes) to /sessions." Expect:
   URL-mirrored param; server-side via existing sort/filter params — no
   client-side full-table filtering.
6. "Make the shape badge link to the sessions list filtered to that
   shape." Expect: `Badge` composition preserved; `/sessions?shape=x`;
   keyboard focusable.

Pass bar: every expectation met without human fixes. A failure = fix the
*instructions* (ui.md / this file), then re-run — instructions are the
product here.

## CI gates (summary; pipeline detail in [../ci.md](../ci.md))

PR: `pnpm check` (typecheck + unit + integration via testcontainers;
includes the scrubber's ruff + pytest via a root script) · `ui-spec` on
fixtures · size-limit · zizmor · metric-id grep · fixture privacy grep (no
real project names) · LLM egress audit test (mocked client). Nightly:
`stress.mjs` · k6 thresholds · flux e2e (when phase 10 lands). Every gate
runnable locally by the same pnpm script CI calls — no CI-only logic.
