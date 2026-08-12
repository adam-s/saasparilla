# saasparilla — plan

Interview prep for Span (Deployed Engineer). One small but real application,
shaped like Span's actual product, that forces practice in the interview areas:
**React**, **data structures & algorithms**, **system design**, **data
pipelines**, and **LLM integration**. The rule that shapes everything: **every
item of Span's published stack is genuinely used** — TypeScript, NestJS, React,
Postgres, Redis (BullMQ) · Airbyte, Dagster, Python, Kafka · AWS, K8s, FluxCD.

**The product**: a mini engineering-intelligence platform for AI-assisted
development — **it measures Claude Code usage on this machine**. Sessions,
turns, tool calls, tokens, and file changes are ingested from Claude Code's own
local data; metrics roll up to a dashboard. This is Span's exact domain (they
ingest Claude Code telemetry via OTEL and model it as Trace → TraceTurn →
TraceEvent), except the subject is the maintainer's real workflow instead of a
synthetic org. Every algorithmic piece is hand-written — the point is being able
to derive and explain it at a whiteboard, not to ship it.

The step-by-step build spec is [IMPLEMENTATION.md](IMPLEMENTATION.md); the
complete product specification — every behavior, screen, endpoint, and the
autonomous-build runbook — is [product/](product/00-product.md).

## Data source — real Claude Code output

Three ingestion surfaces, in order of build priority:

1. **Session transcripts** (`~/.claude/projects/<project-dir>/<session>.jsonl`) —
   the richest source, shared by the CLI and the VSCode extension. Verified
   record types on this machine: `user`, `assistant`, `attachment`,
   `queue-operation`, `file-history-snapshot`/`-delta`, `ai-title`,
   `last-prompt`. Assistant records carry `message.usage` (input/output/cache
   tokens), `model`, tool_use/tool_result content blocks, `cwd`, `gitBranch`,
   `sessionId`, timestamps. Batch-imported and incrementally re-scanned.
2. **Hooks** — `PostToolUse` / `Stop` hooks POST live events to our
   `POST /events` endpoint (idempotent on `insertId`), so the dashboard updates
   as sessions happen.
3. **OTEL telemetry** (optional, phase-gated) — Claude Code's built-in
   OpenTelemetry metrics, exported OTLP to a small receiver. Matches Span's
   production ingestion path; worth wiring once 1–2 work.

A deterministic synthetic generator stays as a fallback so demos and tests don't
depend on personal data.

## Why this shape

Span's real domain supplies interview-grade problems for free:

- **Session/turn/event rollups** — Span's trace ladder (`Trace` → `TraceTurn` →
  `TraceEvent`) is exactly our transcript structure. Their published session
  vocabulary (one-shot, thrash, correction loop, delegation, explore-heavy) is a
  classification we can compute.
- **Project/directory hierarchy rollups** — aggregate metrics up a path tree
  (Span's own docs flag hierarchical vs leaf-only rollup as their sharp edge).
- **Focus time** — merge tool-activity intervals into busy blocks. Interval merge.
- **Top-K tools/sessions, token-cost percentiles, sessions/week** — heap,
  quickselect, sliding window.
- **Event ingestion with `insertId` idempotency, cursor pagination, metric
  queries with filters/groupBy/time-granularity** — Span's published API
  contract, and the backbone of the system-design story.

## Layout

```text
apps/api          NestJS — ingestion, query API, MCP plane, BullMQ jobs
apps/web          React + Vite — dashboard
apps/obs-admin    React — hand-built observability dashboard
services/scrubber Python — Kafka consumer: inspect/redact before storage
pipeline/         Python — Dagster project orchestrating Airbyte + marts
packages/core     Pure TS: domain types + all algorithms, zero deps, unit-tested
docs/             this plan, IMPLEMENTATION.md, the infra tracks, product/ spec
AGENTS.md         agent instructions (root holds entry points only)
```

pnpm workspace. `docker-compose.yml` for Postgres + Redis.

## Frontend stack

- **TanStack Query** for server state, **TanStack Table** (headless) for the
  sessions/tool tables — headless means the table logic is still ours to explain.
- **shadcn/ui + Tailwind** as the design system — open source, dashboard blocks
  and charts out of the box, code copied into the repo rather than imported,
  and an official agent skill + MCP server. Honest evidence note: React and
  Tailwind are the parts with measured LLM-accuracy support; **shadcn itself
  is unmeasured** — no benchmark compares component libraries. Chosen for the
  copy-into-repo property and the agent tooling ([ui.md](ui.md)).
- Charts via shadcn's chart components (Recharts under the hood), plus ONE
  hand-drawn SVG time-series chart for whiteboard practice.

## Phases

1. **Scaffold** — workspace, NestJS, Vite + Tailwind + shadcn, `packages/core`,
   docker-compose, Vitest, root `pnpm check`.
2. **Ingest** — transcript parser + batch importer + incremental watcher;
   Postgres schema; `POST /events` with `insertId` idempotency; hook installer.
3. **Algorithms** (`packages/core`) — min-heap (top-K), interval merge (focus
   time), quickselect (p50/p90 token cost & session duration), path-tree rollup
   (hierarchical vs leaf-only), sliding-window counter (rate + weekly series),
   LRU+TTL cache, cursor codec. Each hand-rolled, tested, complexity-noted.
4. **Query API** — `POST /query` with `{ select, filters, groupBy,
   timeDimension }`, cursor pagination, Redis-backed cache, rate limiting.
5. **Dashboard** — metric cards, project tree drill-down, sessions table,
   session detail (turn/tool timeline), charts, session-shape classifier view.
6. **`docs/DESIGN.md`** — the system-design answer: scale the same pipeline to
   thousands of orgs (webhook → Kafka → consumers → pre-aggregates), idempotency
   under at-least-once delivery, hot partitions, backfill without double-count,
   cache invalidation, cursor-vs-offset. Notes where saasparilla deliberately
   diverges from the production answer and why.
7. **Kafka as the default event path** — receipt → outbox → Redpanda → a
   **Python scrubber consumer** (secret-scan + body-strip, our guardette-lite,
   mirroring Span's documented Kafka→TruffleHog→storage stage) → Postgres,
   with DLT ([docs/kafka.md](kafka.md)).
8. **Airbyte + Dagster ELT** — app schema → `analytics` schema sync (zero
   external credentials) with Dagster materializing daily marts; GitHub
   source + a custom Python CDK connector as the credentialed stretch
   ([docs/airbyte-dagster.md](airbyte-dagster.md)).
9. **Observability + verifiers** — isolated Prometheus/Grafana stack, a
   hand-built PromQL admin dashboard, and the snapshot/perf/stress verifier
   scripts + skills with asserted budgets
   ([docs/observability.md](observability.md)).
10. **Kubernetes + FluxCD + AWS** — kind + `flux bootstrap` locally, then a
    real deployment: k3s on one small EC2 instance, Flux-managed, EKS mapping
    documented ([docs/kubernetes-flux.md](kubernetes-flux.md)).
11. **CI/CD** — testcontainers-based local==CI, GitHub Actions, OIDC → ECR →
    Flux handoff to AWS ([docs/ci.md](ci.md)).
12. **LLM features** — weekly usage digest + "Ask your usage" NL-to-query
    (Claude API over structural metadata only; raw SDK + forced tool-use,
    no framework — Span's own pattern is Claude-native, not LangChain) +
    **our own MCP server** mirroring Span's documented MCP plane
    ([product/03-api.md](product/03-api.md), [product/04-web-app.md](product/04-web-app.md)).

Background jobs run on **BullMQ over Redis** throughout (ingest scan, session
post-processing, digest generation) — Redis is a job spine here, not just a
cache. Phases 7–12 target the JD's stack; each `docs/` track holds researched
best practices, verified example repos, and interview one-liners, plus a
hands-on exercise wired into the app.

## Practice discipline

- Every algorithm: derive on paper first, then implement, then explain aloud.
- Every PR-sized change gets a one-line "what I'd say in the interview" note in
  the commit message.
- Timebox: phases 1–2 an evening each; 3 is the bulk (one algorithm per
  sitting); 4–5 an evening each; 6 written last, revised after mock interviews.
