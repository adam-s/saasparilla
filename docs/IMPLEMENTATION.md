# saasparilla — implementation spec

The specific, file-by-file build plan. [PLAN.md](PLAN.md) says why; this says
what and how. Tasks are numbered `T<phase>.<n>` and each has acceptance
criteria. Work top to bottom; every task leaves `pnpm check` green.

Conventions used throughout:

- "AC" = acceptance criteria. A task is done when all its ACs pass.
- All paths are repo-relative unless they start with `~`.
- SQL is hand-written (no ORM). Algorithms are hand-written (no libraries).
  Both are interview-explainability decisions, recorded in AGENTS.md.

---

## 0. Locked decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Runtime | Node 24 (installed: v24.16.0) | native TS strip-types, fetch, test speed |
| Package manager | pnpm 10 (installed: 10.34.5) | workspace support, Span-adjacent tooling |
| API framework | NestJS 11 | Span's stack |
| DB | Postgres 16 in Docker on port **5433** | host has a Homebrew Postgres 14 that may own 5432 |
| DB access | `pg` Pool + hand-written SQL migrations | no ORM — SQL is interview material |
| Cache + jobs | Redis 7 in Docker on port **6380** | avoid host collisions |
| Background jobs | **BullMQ** (`@nestjs/bullmq`) | Redis as the job spine — ingest scan, post-processing, digest; Span-plausible Redis use |
| Event path | **Kafka (Redpanda local) is the DEFAULT** — receipt → outbox → topic → scrubber → Postgres | mirrors Span's documented receipt→inspect→store pipeline |
| Scrubber | **Python 3.12** service (`services/scrubber`): confluent-kafka + **FastAPI + Pydantic v2** models + detect-secrets | mirrors guardette's documented stack (`fastapi`, `pydantic>=2.4.2`) verbatim |
| LLM frameworks | **none — raw `@anthropic-ai/sdk` + forced tool-use, plus our own MCP server** | no LangChain/Mastra evidence at Span; their pattern is MCP + Claude-native plugins. A framework would add abstraction we'd have to explain away; adopt one only if features grow into multi-step agent graphs |
| ELT | Airbyte (Postgres→Postgres, `analytics` schema) + Dagster marts | zero-credential local ELT; Span writes its own Python connectors |
| LLM provider | **`claude -p` CLI shim is the default** (plan-billed, zero API cost — the proven job-hunter/goldseam pattern: `--output-format json`, parse `result` + `total_cost_usd`); `@anthropic-ai/sdk` as optional alternative; `LLM_PROVIDER=claude-cli\|anthropic-api\|none`, auto-detected | JD: "integrated LLMs into products" — without API spend |
| AWS target | **k3s on one small EC2, Flux-managed** (EKS documented as the mapping) | real AWS+K8s+Flux at hobby cost; stoppable |
| Frontend | Vite 7 + React 19 | Span's stack |
| Server state | TanStack Query v5 | requested; industry default |
| Tables | TanStack Table v8 (headless) | requested; logic stays ours to explain |
| Design system | shadcn/ui + Tailwind v4 | requested; dashboard blocks + the largest LLM-doc footprint |
| Charts | shadcn chart components (Recharts) + one hand-drawn SVG | speed + one whiteboard-grade artifact |
| Tests | Vitest 3 everywhere; supertest for API e2e | one runner to remember |
| Data source | Claude Code local data (see §2) | Span's actual domain |
| API ports | api **3001**, web **5173** | Vite default; 3000 often taken |

Version pins are minimums; take whatever minor pnpm resolves at install time and
commit the lockfile.

---

## 1. Repo layout (target state)

```text
saasparilla/
├── AGENTS.md / CLAUDE.md        # agent entry points — root holds only these
├── .agents/reference/anthropic-conventions.md
├── package.json                  # workspace root: scripts only, no deps
├── pnpm-workspace.yaml
├── docker-compose.yml
├── .github/workflows/ci.yml
├── docs/                         # all long-form prose lives here
│   ├── PLAN.md                   # why this project, the 11 phases
│   ├── IMPLEMENTATION.md         # this file — the build spec
│   ├── DESIGN.md                 # phase 6 — the system-design answer
│   ├── kafka.md                  # phase 7 study track + exercise
│   ├── airbyte-dagster.md        # phase 8 study track + exercise
│   ├── observability.md          # phase 9 spec (obs stack, obs-admin, verifiers)
│   ├── kubernetes-flux.md        # phase 10 study track + exercise
│   ├── ci.md                     # phase 11 pipeline spec
│   ├── ui.md                     # dashboard UX strategy (agent-built UI rules)
│   ├── debugging.md              # trace spine (TS+py+browser) + worktree protocol
│   └── product/                  # 00–07: the complete product spec + runbook
├── packages/core/
│   ├── package.json              # zero runtime deps
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts              # public exports
│       ├── types.ts              # domain types (Session, Turn, ToolCall, …)
│       ├── transcript/
│       │   ├── records.ts        # raw JSONL record types (verified schema)
│       │   ├── parse.ts          # line → record
│       │   └── assemble.ts       # records → Session/Turn/ToolCall
│       ├── alg/
│       │   ├── heap.ts           # min-heap + topK
│       │   ├── intervals.ts      # merge + coverage
│       │   ├── quickselect.ts    # kth element + percentile
│       │   ├── path-tree.ts      # hierarchical vs leaf-only rollup
│       │   ├── sliding-window.ts # counter + bucketed series
│       │   ├── lru.ts            # LRU + TTL cache
│       │   └── cursor.ts         # keyset cursor codec
│       ├── debug.ts              # trace spine (docs/debugging.md contract)
│       ├── shape.ts              # session-shape classifier
│       └── pricing.ts            # model → $/MTok table (editable, labeled "estimated")
│       └── __tests__/            # one test file per module, complexity note at top
├── apps/api/
│   ├── package.json
│   ├── tsconfig.json
│   ├── migrations/
│   │   ├── 0001_init.sql
│   │   └── migrate.ts            # tiny runner: applied table + lexicographic order
│   └── src/
│       ├── main.ts
│       ├── app.module.ts
│       ├── db.ts                 # pg Pool provider
│       ├── redis.ts              # ioredis provider
│       ├── ingest/
│       │   ├── ingest.module.ts
│       │   ├── scanner.service.ts    # ~/.claude/projects walker + watermarks
│       │   ├── importer.service.ts   # assemble + upsert
│       │   └── events.controller.ts  # POST /events (insertId idempotent)
│       ├── query/
│       │   ├── query.module.ts
│       │   ├── query.controller.ts   # POST /query, GET /metadata/metrics
│       │   ├── query.service.ts      # SQL builder + rollup + pagination
│       │   ├── metrics.catalog.ts    # metric id → SQL fragment + unit
│       │   └── cache.service.ts      # Redis + core LRU, watermark-keyed
│       └── common/
│           ├── rate-limit.guard.ts   # core sliding-window counter
│           └── errors.ts
├── apps/web/
│   ├── package.json
│   ├── vite.config.ts            # @tailwindcss/vite + /api proxy → :3001
│   ├── components.json           # shadcn config
│   └── src/
│       ├── main.tsx  App.tsx  index.css
│       ├── api/client.ts         # typed POST /query wrapper
│       ├── api/hooks.ts          # useMetrics/useSessions/useSessionDetail
│       ├── components/           # MetricCard, ProjectTree, SessionsTable,
│       │                         # SessionTimeline, ShapeBadge, TokensChart,
│       │                         # FocusTimeSvg (hand-drawn), ui/ (shadcn)
│       └── pages/                # Overview.tsx, Project.tsx, Session.tsx
├── services/scrubber/            # phase 7: Python Kafka consumer (uv, FastAPI
│                                 #   health, confluent-kafka, detect-secrets, pytest)
├── apps/obs-admin/               # phase 9: hand-built PromQL dashboard (port 5174)
├── obs/docker-compose.yml        # phase 9: Prometheus + Grafana, own lifecycle
├── scripts/                      # phase 9: snapshot / perf-profile / api-bench /
│                                 #          ui-spec / stress  (hnswered pattern)
├── perf/budgets.json             # phase 9: one budget file, three consumers
├── pipeline/                     # phase 8: Dagster project (uv + dg)
├── deploy/ + clusters/           # phase 10: manifests + Flux GitOps entrypoint
└── tools/
    ├── seed.ts                   # deterministic synthetic transcripts
    └── install-hooks.ts          # writes the Claude Code hook config (§2.3)
```

---

## 2. Data source contracts (verified)

### 2.1 Session transcripts — primary source

Location: `~/.claude/projects/<munged-cwd>/<session-uuid>.jsonl`, where
`<munged-cwd>` is the absolute project path with non-alphanumerics → `-`
(e.g. `-Users-adamsohn-Projects-saasparilla`). **The CLI and the VSCode
extension write to the same store** — verified empirically on this machine
(this project's own VSCode-launched session appears there), though the docs
don't state it — so one ingestion path covers both.

⚠ The JSONL format is officially internal and can change between Claude Code
versions (<https://code.claude.com/docs/en/sessions.md>). Two consequences,
already reflected below: the parser never throws on unknown record types or
fields, and the importer logs a per-scan count of unrecognized records — a
spike after a Claude Code upgrade is the signal to re-verify this section.
Also relevant: `cleanupPeriodDays` (default **30**) prunes old transcripts —
our Postgres copy is the durable store, another reason ingestion must not
depend on files sticking around.

Record types observed on this machine (2026-08-12, Claude Code with
`version` field per record):

| type | purpose | fields we use |
| --- | --- | --- |
| `user` | prompt OR tool result | `uuid`, `parentUuid`, `promptId`, `timestamp`, `sessionId`, `cwd`, `gitBranch`, `version`, `isSidechain`, `message.content[]`, `toolUseResult` |
| `assistant` | model output | `uuid`, `parentUuid`, `requestId`, `timestamp`, `message.model`, `message.usage`, `message.content[]`, `isSidechain` |
| `attachment` | files/context attached | counted only |
| `queue-operation` | prompt queueing | ignored |
| `file-history-snapshot` / `file-history-delta` | edit tracking | ignored (v1) |
| `ai-title` | session title | `aiTitle` → `sessions.title` |
| `last-prompt` | resume pointer | ignored |

`message.usage` keys (verified): `input_tokens`, `output_tokens`,
`cache_read_input_tokens`, `cache_creation_input_tokens`, plus
`cache_creation`, `server_tool_use`, `service_tier`, `inference_geo`, `speed`,
`iterations`. We persist the four token counts and `service_tier`.

`message.content[]` block types (verified): `text`, `thinking`, `tool_use`
(`id`, `name`, `input`), `tool_result` (`tool_use_id`, `content`,
`is_error?`). The `user`-record `toolUseResult` object carries rich per-tool
results — keys observed include `durationMs`, `stdout`, `stderr`,
`filePath`, `structuredPatch`, `interrupted`, `bytes`. Treat every
`toolUseResult` field as optional.

**Disambiguation rule** (load-bearing): a `user` record is a *tool result*,
not a new prompt, when its `message.content` contains a `tool_result` block
or the record has `toolUseResult`. Only non-meta (`isMeta` absent/false),
non-sidechain user records with text content start a new turn.

### 2.2 Hooks — live events (contracts verified against official docs)

Configured in `~/.claude/settings.json` under `hooks`. Claude Code has a
**native `http` hook type** — no shell script needed: it POSTs the event JSON
(`Content-Type: application/json`) to a URL and expects a 2xx. We register:

```jsonc
{
  "hooks": {
    "PostToolUse": [{ "hooks": [{ "type": "http", "url": "http://localhost:3001/hooks", "timeout": 5 }] }],
    "Stop":        [{ "hooks": [{ "type": "http", "url": "http://localhost:3001/hooks", "timeout": 5 }] }]
  }
}
```

Verified payload fields (all events): `session_id`, `prompt_id`,
`transcript_path`, `cwd`, `permission_mode`, `hook_event_name`. Per event:
`PostToolUse` adds `tool_name`, `tool_input`, `tool_output`, `tool_use_id`;
`Stop` adds `stop_reason`, `last_assistant_message`; `UserPromptSubmit` adds
`user_prompt`; `SessionStart` adds `resume_reason`, `model`. Docs:
<https://code.claude.com/docs/en/hooks.md>

`POST /hooks` (distinct from the generic `/events`) accepts the raw hook
payload and derives the idempotency key server-side: `tool_use_id` for
PostToolUse, `<session_id>:<prompt_id>:stop` for Stop. Delivery is
at-least-once and unordered; a hook response body is optional — return `{}`
so we never influence the session (hook responses CAN steer Claude Code;
ours must not). If the API is down the hook times out harmlessly in 5s and
the data still arrives later via the transcript scan — hooks are a latency
optimization, never the source of truth.

### 2.3 OTEL — optional third surface (contracts verified)

Claude Code ships a full OpenTelemetry surface
(<https://code.claude.com/docs/en/monitoring-usage.md>). Enable with:

```bash
CLAUDE_CODE_ENABLE_TELEMETRY=1
OTEL_METRICS_EXPORTER=otlp  OTEL_LOGS_EXPORTER=otlp
OTEL_EXPORTER_OTLP_PROTOCOL=http/json
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:3001/otel
```

Metrics (complete, verified): `claude_code.session.count`,
`claude_code.token.usage` (attrs `type`=input|output|cacheRead|cacheCreation,
`model`), `claude_code.cost.usage` (USD), `claude_code.active_time.total`,
`claude_code.lines_of_code.count` (`type`=added|removed),
`claude_code.commit.count`, `claude_code.pull_request.count`,
`claude_code.code_edit_tool.decision` (accept|reject). Events include
`claude_code.api_request` (tokens + `cost_usd` + `duration_ms` per request)
and `claude_code.tool_result` (`tool_name`, `success`, `duration_ms`). All
carry `session.id`.

Receiver: `POST /otel/v1/metrics` + `/otel/v1/logs` accepting OTLP/HTTP
JSON, mapping data points onto `events` rows (insertId =
`otel:<session.id>:<metric>:<timeUnixNano>`). Phase-gated: build only after
transcripts + hooks work. Note for DESIGN.md: OTEL is documented for the
CLI/SDK; the VSCode extension's OTEL emission is undocumented — one more
reason transcripts stay the source of truth.

### 2.4 Synthetic fallback

`tools/seed.ts` generates N synthetic session JSONL files into
`fixtures/projects/` using a seeded PRNG (mulberry32; seed in the file, no
`Date.now()`); same seed ⇒ byte-identical output. Used by unit tests and
demos so nothing depends on personal data. AC: running twice produces
identical bytes (`diff -r` clean).

---

## 3. Phase 1 — scaffold

**T1.1 Workspace.** Root `package.json` (`"private": true`,
`"packageManager": "pnpm@10.34.5"`) with scripts:

```jsonc
{
  "scripts": {
    "check": "pnpm -r typecheck && pnpm -r test",
    "dev": "pnpm --parallel --filter ./apps/* dev",
    "migrate": "pnpm --filter api migrate",
    "seed": "node --experimental-strip-types tools/seed.ts",
    "ingest": "pnpm --filter api ingest"
  }
}
```

`pnpm-workspace.yaml`: `packages: ["apps/*", "packages/*"]`.
AC: `pnpm -r exec node -e "console.log(1)"` runs in all three packages.

**T1.2 docker-compose.yml.**

```yaml
services:
  postgres:
    image: postgres:16-alpine
    ports: ["5433:5432"]
    environment: { POSTGRES_USER: saas, POSTGRES_PASSWORD: saas, POSTGRES_DB: saasparilla }
    volumes: [pgdata:/var/lib/postgresql/data]
  redis:
    image: redis:7-alpine
    ports: ["6380:6379"]
volumes: { pgdata: {} }
```

AC: `docker compose up -d && psql postgresql://saas:saas@localhost:5433/saasparilla -c 'select 1'`.

**T1.3 packages/core.** `tsc --noEmit` typecheck, Vitest, **zero
`dependencies`**. AC: `pnpm --filter core test` runs an example test.

**T1.4 apps/api.** `pnpm dlx @nestjs/cli@latest new` shape, trimmed: no
spec-per-file noise, Vitest instead of Jest. Env via `.env`
(`DATABASE_URL=postgresql://saas:saas@localhost:5433/saasparilla`,
`REDIS_URL=redis://localhost:6380`, `PORT=3001`). AC: `pnpm --filter api dev`
serves `GET /healthz` → `{ ok: true }`.

**T1.5 apps/web.** Per [ui.md](ui.md): `pnpm dlx shadcn@latest init -t vite`
with **`--base radix` pinned** and a **preset** picked deliberately (Nova or
Rhea — the compact/dashboard styles; `baseColor` and `cssVariables` are
**immutable after init**, so this is the one-shot decision of the phase).
Then `shadcn add dashboard-01` plus `button card table badge tabs select
skeleton tooltip separator sidebar chart`; define `--chart-1..5`; wire the
agent tooling (`shadcn mcp init --client claude`, `npx skills add
shadcn/ui`, resolved preset code recorded in ui.md); add
`eslint-plugin-tailwindcss` with `no-arbitrary-value: error` to `pnpm
check`. Vite proxy: `/api` → `http://localhost:3001`. AC: `pnpm --filter
web dev` renders the dashboard-01 shell; `pnpm --filter web build` passes;
an arbitrary-value class fails `pnpm check`.

**T1.6 CI.** `.github/workflows/ci.yml`: pnpm install (frozen lockfile) →
`pnpm check`. Postgres/Redis as services when API e2e lands. AC: workflow
green on push.

---

## 4. Phase 2 — schema + ingestion

### 4.1 `migrations/0001_init.sql` (T2.1)

```sql
create table projects (
  id         text primary key,          -- munged dir name, e.g. -Users-adamsohn-Projects-saasparilla
  path       text not null unique,      -- ltree-style dotted path: Users.adamsohn.Projects.saasparilla
  name       text not null              -- leaf: saasparilla
);

create table sessions (
  id            uuid primary key,
  project_id    text not null references projects(id),
  title         text,
  model         text,                   -- last model seen
  git_branch    text,
  cc_version    text,
  started_at    timestamptz not null,
  ended_at      timestamptz not null,
  turn_count    int not null default 0,
  input_tokens  bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_read_tokens     bigint not null default 0,
  cache_creation_tokens bigint not null default 0,
  est_cost_usd  numeric(10,4),          -- from pricing.ts, labeled estimate
  shape         text                    -- one-shot|thrash|correction-loop|hand-holding|delegation|explore-heavy|other
);
create index on sessions (project_id, started_at);

create table turns (
  id          bigint generated always as identity primary key,
  session_id  uuid not null references sessions(id) on delete cascade,
  idx         int not null,             -- 0-based within session
  prompt_uuid uuid,
  prompt_chars int,
  started_at  timestamptz not null,
  ended_at    timestamptz,
  input_tokens bigint default 0, output_tokens bigint default 0,
  unique (session_id, idx)
);

create table tool_calls (
  id          text primary key,         -- tool_use block id (globally unique)
  session_id  uuid not null references sessions(id) on delete cascade,
  turn_idx    int not null,
  name        text not null,            -- Bash, Read, Edit, Write, Agent, …
  started_at  timestamptz not null,
  duration_ms int,
  is_error    boolean not null default false
);
create index on tool_calls (session_id, started_at);
create index on tool_calls (name);

create table events (                    -- POST /events + hook deliveries
  id          bigint generated always as identity primary key,
  insert_id   text not null unique,      -- idempotency key (Span's contract)
  type        text not null,             -- toolUsed | sessionEnded | deploy | …
  payload     jsonb not null,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now()
);

create table ingest_files (              -- incremental-scan watermarks
  path         text primary key,
  size_bytes   bigint not null,
  mtime        timestamptz not null,
  byte_offset  bigint not null,          -- resume point; reset to 0 if file shrank
  last_scan_at timestamptz not null
);

create table ingest_watermark (          -- single-row version for cache keys
  id int primary key default 1 check (id = 1),
  version bigint not null default 0
);
insert into ingest_watermark default values;
```

`migrate.ts`: creates `schema_migrations(name text primary key, applied_at)`,
applies `*.sql` in lexicographic order inside a transaction. AC: running twice
is a no-op; `\dt` shows all eight tables.

`0001_init.sql` is the **phase-2 scope only**. Later phases add numbered
migrations, and numbers are claimed in BUILD order, not reserved by this
list — `0002` (project-path fix) and `0003` (ingest heartbeat) landed en
route, so M6's outbox + `events.redactions` shipped as `0004`. Next:
`0005` the `analytics` schema grant (M7 — Airbyte/Dagster own its tables),
`0006` `digests` + `llm_calls` (M8). Entity definitions for those live in
[product/01-domain.md](product/01-domain.md); never widen 0001
retroactively.

### 4.2 Transcript parsing (`packages/core/src/transcript/`) (T2.2)

- `records.ts` — TS types for the §2.1 record set. Unknown record types parse
  to `{ type: string }` and are counted, never thrown on (forward compat).
- `parse.ts` — `parseLine(line: string): RawRecord | null` (null on JSON
  error; caller counts). `parseFile(text: string): RawRecord[]`.
- `assemble.ts` — `assembleSession(records: RawRecord[]): AssembledSession`:
  1. Partition out sidechain records (`isSidechain: true`) — count them,
     attribute their usage to the session, but don't create turns.
  2. Walk main-chain records in file order. New turn on each non-meta `user`
     record with a text block and no `tool_result`/`toolUseResult` (§2.1 rule).
  3. Fold each `assistant` record's `usage` into the current turn + session;
     collect `tool_use` blocks as pending calls keyed by block id.
  4. On a `user` tool-result record, close the matching pending call:
     `duration_ms` from `toolUseResult.durationMs` when present, else delta to
     the assistant record's timestamp; `is_error` from the block's `is_error`.
  5. Session `started_at`/`ended_at` = first/last record timestamps;
     `title` from `ai-title`; `model` = last assistant model.

Tests (fixtures built by `tools/seed.ts` + one 20-line hand-written fixture
per edge case): tool result vs prompt disambiguation; unmatched tool_use
(interrupted session) closes with `duration_ms = null`; sidechain exclusion;
malformed line skipped and counted; empty file → error, not empty session
(silent-empty is the classic ingestion lie).

### 4.3 Scanner + importer (`apps/api/src/ingest/`) (T2.3)

`scanner.service.ts` — a BullMQ **repeatable job** on the `ingest` queue
(every 30s, plus one enqueue at boot): walk
`CLAUDE_PROJECTS_DIR` (env; default `~/.claude/projects`), for each `*.jsonl`
compare (size, mtime) to `ingest_files`. Changed → read from `byte_offset`
(file shrank ⇒ reset to 0 and full re-read), hand new lines to the importer,
update watermark row, bump `ingest_watermark.version` once per sweep that
changed anything.

`importer.service.ts` — re-assembles the session from all its records (cheap
at personal scale; re-assembly beats incremental state for correctness) and
upserts: `insert … on conflict (id) do update` for `sessions`; delete+insert
`turns`/`tool_calls` for that session in the same transaction. AC: importing
this repo's own transcripts twice yields identical row counts (idempotent);
`select count(*) from sessions` > 0 after first run against real data.

### 4.4 `POST /events` (T2.4)

Body: `{ insertId: string, type: string, occurredAt: ISO8601, payload: object }`.
`insert … on conflict (insert_id) do nothing`; respond `202 { deduped: bool }`.
400 on missing fields, 413 over 64 KB. AC: same body twice → second response
`deduped: true`, one row.

### 4.5 Hook installer (T2.5)

`tools/install-hooks.ts` prints (or with `--write`, merges into
`~/.claude/settings.json`) the §2.2 hook config; `--uninstall` removes it;
`--file <path>` targets an alternate settings file. Never overwrites
unrelated settings — read-modify-write with a backup file.
AC (builder-safe — the live `--write` is a maintainer-only step, see the
runbook): `--write --file <tmp copy>` then `--uninstall --file <tmp copy>`
round-trips byte-identically; and a simulated PostToolUse + Stop payload
POSTed to `/hooks` from fixtures produces exactly the expected event rows.

---

## 5. Phase 3 — algorithms (`packages/core/src/alg/`)

Shared rules: no imports, no `any`, every file ≤ ~120 lines, test file opens
with a complexity note comment. Derive on paper before implementing.

**T3.1 `heap.ts`** — `class MinHeap<T>(compare)` with `push/pop/peek/size`;
`topK<T>(items: Iterable<T>, k, compare): T[]` keeping a size-k min-heap.
O(n log k), O(k) space. Used for: top tools by call count, top sessions by
cost. Tests: k > n; duplicate keys; comparator stability documented (heap is
unstable — say so).

**T3.2 `intervals.ts`** — `mergeIntervals(iv: [number, number][]): [number, number][]`
(sort by start + sweep) and `coverage(iv): number`. O(n log n). Used for:
**focus time** = merged coverage of per-tool-call activity windows
(`started_at`, `started_at + duration_ms`, minimum 30s floor) per day. Tests:
touching endpoints merge; contained intervals; empty input → `[]` not `[0,0]`.

**T3.3 `quickselect.ts`** — `quickselect(xs: number[], k): number` (in-place,
random-ish pivot via fixed LCG so tests are deterministic) and
`percentile(xs, p)` with the linear-interpolation definition written in the
doc comment. Average O(n), worst O(n²) — state it and why we accept it. Used
for: p50/p90 session duration, tokens/turn, cost/session. Tests: against a
sort-based oracle on 1k random arrays (seeded); single element; p=0/p=100.

**T3.4 `path-tree.ts`** — build a trie from dotted paths
(`Users.adamsohn.Projects.saasparilla`);
`rollup(nodeValues, mode: 'hierarchical' | 'leaf-only')` returns per-node
aggregates. Hierarchical: node = own + descendants. Leaf-only: node = sum of
leaf descendants only (Span's deployments gotcha — non-leaf own-values are
excluded by design; the test names this). O(nodes). Used for: project-tree
drill-down. Tests: both modes on the same 3-level fixture with a value on an
interior node — results differ and the difference is exactly the interior
own-value.

**T3.5 `sliding-window.ts`** — `class SlidingWindowCounter(windowMs, buckets)`
ring buffer: `hit(now)`, `count(now)`. O(1) per op, O(buckets) space,
documented over-count bound of one bucket width. Used for: API rate limiting
(100 req/min default) and weekly `sessions/deploys` series (here bucket =
day). Tests: fake clock; window rollover; the over-count bound demonstrated,
not hidden.

**T3.6 `lru.ts`** — `class LruTtl<K, V>(capacity, ttlMs)` — doubly-linked
list + Map, O(1) get/set/evict; TTL checked lazily on get. Used by the query
cache in front of Redis. Tests: eviction order after mixed get/set; expired
entry misses and is purged; capacity 1.

**T3.7 `cursor.ts`** — keyset pagination codec:
`encodeCursor({ sortKey, id })` → base64url of JSON; `decodeCursor` validates
shape and rejects tampering (bad base64, missing fields) with a typed error.
The doc comment states *why keyset beats OFFSET* (stable under inserts, O(1)
per page vs O(offset)). Tests: round-trip; tampered input; unicode sort keys.

**T3.8 `shape.ts`** — `classifySession(s: AssembledSession): Shape` with
Span's published vocabulary, computed from cheap features (turn count, tool
mix, edit-to-same-file repeats, Agent-tool presence, inter-prompt gaps):

| shape | heuristic (v1 — tune later) |
| --- | --- |
| one-shot | 1 turn, ≥1 tool call, no error results |
| delegation | any `Agent`/`Task` tool_use |
| explore-heavy | ≥60% of calls are Read/Grep/Glob/WebFetch/WebSearch |
| correction loop | ≥3 turns and ≥50% of prompts arrive <2 min after previous stop |
| thrash | ≥3 Edit/Write to one file in one turn, or ≥25% error results |
| hand-holding | ≥6 turns, <2 tool calls per turn |
| other | none of the above (checked in table order, first match wins) |

Tests: one synthetic fixture per shape; the precedence order is itself a test.

AC for phase 3: every module has tests + complexity note; `pnpm --filter core
test` < 5s; no file imports anything.

---

## 6. Phase 4 — query API (`apps/api/src/query/`)

### 6.0 NestJS module strategy

The boundary rule: **hand-roll the algorithm, use the Nest module for wiring
and lifecycle.** Knowing which official module owns which concern is itself
platform-interview material.

| concern | use | note |
| --- | --- | --- |
| config/env | `@nestjs/config` | typed config factory, `.env` |
| background jobs | `@nestjs/bullmq` — queues: `ingest` (repeatable 30s scan job), `post-process` (per-session shape/cost), `digest` (weekly cron) | retries + backoff + a failed queue surfaced in obs-admin; replaces `@nestjs/schedule` for cadence |
| health | `@nestjs/terminus` | `/healthz` with pg + redis indicators — the k8s liveness/readiness story in phase 8 |
| OpenAPI | `@nestjs/swagger` | decorate `/query`/`/events`/`/hooks`; serve `/api-docs`; contract-first talking point |
| rate limiting | custom guard on our `SlidingWindowCounter` | `@nestjs/throttler` is the prod answer — say so in the guard's comment; we hand-roll to own the algorithm |
| validation | `class-validator` + `ValidationPipe` | Nest idiom; whitelist + transform |
| Kafka (phase 7) | `@confluentinc/kafka-javascript` as hand-wired Nest providers | NOT `Transport.KAFKA` — the built-in transport hardcodes unmaintained kafkajs and retries poison messages forever; see [docs/kafka.md](kafka.md) |
| events cross-service | Kafka producer as a Nest provider; the consumer is the Python scrubber | `@nestjs/event-emitter` skipped — cross-service events go through the real pipeline |

### 6.1 Metric catalog (T4.1)

`metrics.catalog.ts` — the only place metric semantics live:

| id | unit | SQL over | definition |
| --- | --- | --- | --- |
| `sessions.count` | count | sessions | rows in range |
| `tokens.total` | tokens | sessions | Σ input+output |
| `tokens.output` | tokens | sessions | Σ output |
| `cost.estimated` | usd | sessions | Σ est_cost_usd |
| `session.duration.p50` / `.p90` | seconds | sessions | quickselect over durations |
| `turns.per_session.p50` | count | sessions | quickselect over turn_count |
| `tools.calls` | count | tool_calls | rows in range |
| `tools.error_rate` | ratio | tool_calls | errors / calls |
| `focus.time` | seconds | tool_calls | interval-merge coverage per bucket |
| `cache.hit_ratio` | ratio | sessions | cache_read / (cache_read + input) |

Percentile and focus-time metrics fetch raw columns and compute in
`packages/core` (quickselect / intervals) — deliberately not SQL, so the
algorithms are exercised. The catalog entry says which strategy each uses.

### 6.2 `POST /query` (T4.2)

Request (Span-shaped):

```jsonc
{
  "metrics": ["tokens.total", "sessions.count"],
  "groupBy": "project",                 // project | model | tool | shape | null
  "filters": [
    { "field": "project.path", "op": "DESCENDANT_OF", "value": "Users.adamsohn.Projects" },
    { "field": "session.shape", "op": "IN", "value": ["thrash", "correction-loop"] }
  ],
  "timeDimension": { "granularity": "week", "start": "2026-05-01", "end": "2026-08-12" },
  "limit": 50,
  "cursor": null
}
```

Response:

```jsonc
{
  "rows": [ { "group": "saasparilla", "ts": "2026-08-04", "tokens.total": 1200000, "sessions.count": 7 } ],
  "annotations": { "tokens.total": { "unit": "tokens" }, "sessions.count": { "unit": "count" } },
  "nextCursor": "eyJz…"                  // null when exhausted
}
```

Rules: filter ops `EQ | IN | GTE | LTE | DESCENDANT_OF` (the last valid only
on `project.path`, implemented via the core path-tree, not SQL ltree — noted
divergence from Span). Granularities `day | week | month`. Unknown metric id
→ 400 listing valid ids. Ordering: `(group, ts, id)` keyset via
`cursor.ts`. AC: e2e (supertest against dockerized Postgres) covers the
example above, cursor walk-through of >2 pages, and every 400 path.

### 6.3 Cache + rate limit (T4.3)

`cache.service.ts`: key = `q:<ingest_watermark.version>:<sha256(canonical
JSON of request)>`. In-process `LruTtl(500, 60s)` in front of Redis
(`SETEX 300`). Invalidation is free: watermark bump changes every key —
state this tradeoff (stale ≤ scan interval, zero invalidation code) in a
comment. `rate-limit.guard.ts`: `SlidingWindowCounter` per client IP, 100
req/min, 429 with `Retry-After`. AC: second identical query in <60s does not
hit Postgres (assert via a query-counter on the pool in tests); 101st request
in a minute → 429.

### 6.4 Metadata (T4.4)

`GET /metadata/metrics` → the catalog (id, unit, description, groupBys).
The web app builds its metric pickers from this — no hardcoded ids in the
frontend. AC: web bundle contains no metric-id string literals.

---

## 7. Phase 5 — dashboard (`apps/web/`)

### 7.1 Data layer (T5.1)

`api/client.ts` — `queryApi(body: QueryRequest): Promise<QueryResponse>`
(fetch, zod-free — hand-rolled type guards, ~30 lines, interview-friendly).
`api/hooks.ts` — TanStack Query v5 hooks; **queryKey = the request body**
(canonical JSON), mirroring the server cache key — a nice symmetry to talk
about. `staleTime: 30_000`. Infinite query for the sessions table
(`getNextPageParam: r => r.nextCursor`).

### 7.2 Pages (T5.2–T5.4)

- **Overview** (`/`): four `MetricCard`s (tokens.total, cost.estimated,
  sessions.count, focus.time — value, unit, Δ vs previous period), a shadcn
  Recharts area chart of tokens/week, a `topK` tools bar list, and the
  **hand-drawn `FocusTimeSvg`**: 14 days × 24h grid of merged focus
  intervals, pure SVG `<rect>`s, hand-computed scales (the whiteboard
  artifact — no Recharts).
- **Project** (`/p/:projectId`): `ProjectTree` sidebar from `path-tree`
  rollup with a hierarchical/leaf-only toggle (demonstrates the Span
  gotcha visually); selecting a node re-scopes every panel via a
  `DESCENDANT_OF` filter; `SessionsTable` (TanStack Table v8: sortable
  columns started_at/duration/tokens/cost/shape, `ShapeBadge` cell, infinite
  scroll via the cursor).
- **Session** (`/s/:sessionId`): `SessionTimeline` — turns as rows, tool
  calls as duration-scaled chips, token usage per turn, the classified shape
  with "why" (the feature values that fired the heuristic — the classifier
  returns its evidence).

Routing: `react-router` v7 (three routes; TanStack Router would be a fourth
new API to learn — declined, noted here as a deliberate scope cut).

### 7.3 States + polish (T5.5)

Every hook consumer renders loading (`Skeleton`), error (retry button), and
empty ("no sessions ingested yet — run `pnpm ingest`") states. Dark mode via
shadcn theming. AC: `pnpm --filter web build` clean; killing the API leaves
every page in a designed error state, not a blank screen.

---

## 8. Phase 6 — `docs/DESIGN.md` (T6.1)

The interview answer, written down. Skeleton to fill (each ~2 paragraphs +
one diagram max):

1. Problem + requirements (functional; scale targets: 5k orgs × 200 devs ×
   20 sessions/day ≈ 20M sessions/day, ~2 KB/session hot row).
2. Ingestion at scale: agent/webhook → gateway → **Kafka** (partition by
   org — then the hot-partition paragraph: one giant org ⇒ key by
   org+project, ordering only needed per session) → consumers → Postgres +
   pre-aggregates. Where saasparilla diverges (poll + single writer) and why
   that's correct at N=1.
3. Idempotency under at-least-once delivery: `insertId` unique-index dedup;
   why exactly-once is a lie at the edges; dedup-window retention.
4. Pre-aggregation vs query-time: daily rollup tables for the dashboard's
   hot queries, raw for drill-down; backfill without double-count
   (recompute-and-replace partitions, never increment).
5. Caching: watermark-keyed keys (what we built) vs event-driven
   invalidation; why "invalidate by changing the key" wins at read-heavy.
6. Pagination: keyset vs offset, with the numbers.
7. Privacy: what Span's guardette redacts and what our equivalent would be
   (transcript bodies stay local; only aggregates leave the machine).
8. Failure modes: scanner dies (watermarks resume), hook endpoint down
   (transcripts backfill — the hook path is an optimization, not the source
   of truth — say this sentence in the interview).

AC: reads aloud in <10 minutes; every section has a stated tradeoff, not
just a choice.

---

## 9. Phases 7–12 — infrastructure + AI tracks

Each track has a researched study doc under `docs/` holding the best
practices, verified example repos, and interview one-liners; this section
only fixes the build tasks. Order matters: 7 and 9 build on the running app;
10 and 11 close the deploy loop.

### Phase 7 — Kafka default event path + Python scrubber ([docs/kafka.md](kafka.md))

The event path (`/hooks`, `/events`) runs **through Kafka by default**,
mirroring Span's documented receipt → inspect → store pipeline. Env
`TRANSPORT=direct` exists for unit tests only.

- **T7.1** Redpanda (single-broker, `--mode dev-container`) + Console join
  `docker-compose.yml`; `kafbat/kafka-ui` not needed (Console ships in-box).
- **T7.2** Producer as a Nest provider (`@confluentinc/kafka-javascript`,
  NOT `Transport.KAFKA` — see §6.0). Transactional outbox: `outbox` row in
  the intake transaction; BullMQ relay job → `usage-events`, key =
  `session_id` (else `insert_id`).
- **T7.3** **`services/scrubber` — Python 3.12** (uv-managed): a
  confluent-kafka consumer that is the pipeline's privacy enforcement —
  strips any body fields, runs `detect-secrets` over remaining strings
  (titles, branch names, paths), redacts hits (`[REDACTED:<type>]` +
  `scrubber_redactions_total`), then upserts to Postgres idempotently
  (`ON CONFLICT (insert_id) DO NOTHING`), manual commit after write.
  Retriable/non-retriable split → `usage-events.dlt` with provenance
  headers. FastAPI `/healthz` + Prometheus `/metrics`. pytest suite; ruff;
  wired into `pnpm check` via a root script.
- **T7.4** Failure drills as tests: broker down → outbox accumulates and
  drains; scrubber down → consumer-lag alarm in obs-admin; poison message →
  DLT, partition keeps flowing; a seeded fake AWS key in a session title →
  stored redacted.
- AC: T7.4 drills green; duplicate delivery → row count unchanged; product
  behavior identical to phase-4 semantics (the transport is invisible to
  the API contract).

### Phase 8 — Airbyte + Dagster ELT ([docs/airbyte-dagster.md](airbyte-dagster.md))

**Zero-credential by design**: the primary sync is our own Postgres app
schema → `analytics` schema, so this phase is fully local and NOT gated on
any PAT.

- **T8.1** `abctl local install --low-resource-mode`; **Postgres source →
  Postgres destination** (`analytics.raw_*`), incremental+dedup on
  `sessions`/`tool_calls` (cursor `ended_at`/`started_at`, PK ids).
- **T8.2** `uvx create-dagster` project in `pipeline/` (more first-class
  Python); `AirbyteWorkspaceComponent` in `defs/`; downstream
  daily-partitioned assets building `analytics.mart_daily_usage` +
  `analytics.mart_tool_stats` (recompute-and-replace, never increment)
  with `AutomationCondition.eager()`. The API's heavy rollups may read the
  marts when present (catalog notes which).
- **T8.3 (stretch, PAT-gated)** GitHub source → `analytics.raw_gh_*`, and a
  **custom Python source connector** via `airbyte-python-cdk` reading our
  own `/query` API — the exact thing Span engineers do (they maintain live
  forks of the CDK).
- AC: a 7-partition backfill is idempotent; deleting a mart and
  re-materializing reproduces identical rows; dashboard renders mart-backed
  numbers equal to query-time numbers on fixtures.

### Phase 9 — Observability + verifiers ([docs/observability.md](observability.md))

- **T9.1** `metrics.ts` catalog + `/metrics`; **T9.2** `obs/` compose stack;
  **T9.3** `api-bench.mjs` + `perf/budgets.json` baselines; **T9.4**
  `apps/obs-admin` with Budgets page; **T9.5** `stress.mjs` + `ui-spec.mjs`
  asserting layers; **T9.6** skills (`perf-verify`, `obs-verify`,
  `stress-test`) under `.agents/skills/` (+ `.claude/skills` symlink).
- AC: obs stack down ⇒ app unaffected; a deliberate regression turns the
  Budgets page red AND fails `stress.mjs`.

### Phase 10 — Kubernetes + Flux + AWS ([docs/kubernetes-flux.md](kubernetes-flux.md))

- **T10.1** `deploy/` Kustomize base for api/web/obs-admin/scrubber,
  terminus + FastAPI `/healthz` as probes; **T10.2** the
  **credential-free GitOps loop, all in Docker**: kind cluster + **Gitea
  container** as the git server (`flux bootstrap gitea` — the real
  bootstrap code path, token minted via Gitea's local API) + **`registry:2`**
  as the ECR stand-in, canonical layout under `clusters/local/`,
  `dependsOn` ordering; **T10.3** close the **image-automation loop
  locally**: build → push `localhost:5000` → ImagePolicy scans →
  ImageUpdateAutomation commits to Gitea → cluster rolls (plus one
  `flux push artifact`/OCIRepository run — the Gitless-GitOps flavor);
  **T10.4 (credential-gated)** the AWS leg — one t4g.small EC2 running
  k3s, `clusters/aws/`, swap Gitea→GitHub + registry:2→ECR and nothing
  else; EKS/Karpenter/Pod-Identity mapping documented, not paid for.
- AC (T10.1–T10.3, fully local): `flux get kustomizations` all Ready; a
  tag push to the local registry rolls the deployment with no kubectl;
  deleting a Deployment self-heals. T10.4 adds: same on EC2;
  stop-instances + start resumes clean.

### Phase 11 — CI/CD ([docs/ci.md](ci.md))

- **T11.1** integration tests move to testcontainers (globalSetup +
  provide/inject; template-DB cloning); scrubber gets pytest +
  testcontainers-python in the same PR gate; **T11.2** PR workflow:
  affected filter → shard → merge-reports → one gate job; size-limit;
  zizmor; ruff/pytest job; SHA-pinned actions, `permissions: {}`;
  **T11.3** main: buildx `type=gha, mode=max` → ECR via OIDC v6 (git-SHA
  tags, api + web + obs-admin + scrubber images) → Flux handoff to the EC2
  k3s cluster; **T11.4** nightly: k6 thresholds + `stress.mjs` + Flux e2e
  on kind.
- AC: every CI stage is a pnpm script that passes locally first; zero
  long-lived AWS keys anywhere in the repo or its secrets.

### Phase 12 — LLM features ([product/03-api.md](product/03-api.md) · [product/04-web-app.md](product/04-web-app.md))

Provider-abstracted; features report through `GET /metadata/features`.
Structural metadata only — never bodies (which are never stored anyway).

**`apps/api/src/llm/` provider interface** —
`complete(prompt, {maxTokens}) → {text, costUsd, model}` with three
adapters:

- `claude-cli.provider.ts` — **the default**: spawn
  `claude -p <prompt> --model claude-sonnet-5 --output-format json`
  (execFile, 180s timeout, 8MB maxBuffer, concurrency 1, and strip
  `ELECTRON_RUN_AS_NODE` from the child env — the documented qa-relocator
  gotcha); parse the JSON envelope (`result`, `total_cost_usd` — recorded
  as *notional*, it's plan-billed); JSON payloads extracted
  fence-strip-then-brace-slice, exactly the proven pattern in
  `~/Projects/job-hunter/scripts/extract-facets.mjs`.
- `anthropic-api.provider.ts` — optional, only if `ANTHROPIC_API_KEY` set;
  may use forced tool-use.
- `mock.provider.ts` — what all tests use.

`LLM_PROVIDER` env picks explicitly; unset = auto-detect (`claude` binary
on PATH → claude-cli, else key → api, else none → `llm: false`).

- **T12.0** LLM plumbing: versioned prompt templates in
  `packages/core/src/prompts.ts` + an `llm_calls` audit table written on
  every model call (tokens, latency, cost, prompt_version — never bodies).
  MLflow's tracing/registry ideas at table-and-module scale; MLflow itself
  is a named non-adoption (no evidence at Span; their LLM observability is
  their own trace product).
- **T12.1** **Weekly digest**: BullMQ cron (Mon 08:00) aggregates the prior
  week (per-project tokens/cost/sessions/shapes/focus + deltas), prompts
  Claude (claude-sonnet-5, temperature 0.2, ≤600 output tokens) for a
  5-bullet engineering-report-style digest, stores a `digests` row;
  `GET /digest/latest`; regenerate via `pnpm digest`. Tests run against a
  mocked Anthropic client; one live smoke test behind the key.
- **T12.2** **Ask your usage**: `POST /ask` — Claude translates the
  question into our own `/query` DSL (tool-use forced against the
  metric-catalog JSON schema), we execute it server-side, return
  `{answer, query, rows}`; the UI renders answer + the underlying query
  (show-your-work, Span's Src-assistant pattern in miniature). Hard caps:
  10 req/min, one LLM call per ask, no chained calls.
- **T12.3** **MCP server**: expose the query plane over MCP
  (`@modelcontextprotocol/sdk`, stdio + streamable-HTTP at `/mcp`) with
  four read tools — `query_metrics`, `list_sessions`, `get_session`,
  `get_digest` — and **one write verb the REST plane doesn't expose**:
  `regenerate_digest` (enqueues the BullMQ job). That asymmetry is
  deliberate — it mirrors Span's own MCP plane, whose 3 write verbs have
  no REST equivalent. No LLM key required (these tools are called BY an
  LLM client); registerable in Claude Code so the tool being measured can
  query its own usage.
- AC: with no key, product runs identically minus the two panels; mocked
  e2e green; live smoke produces a digest under 600 tokens; the `/ask`
  eval set (10 canned questions with expected query shapes,
  `evals/ask-evals.json`) passes on fixtures; MCP tools listable via the
  MCP inspector and `query_metrics` returns rows identical to the REST
  `/query` for the same body.

## 10. Testing summary

| layer | runner | what |
| --- | --- | --- |
| core | Vitest | per-algorithm unit + property-vs-oracle (quickselect, intervals) |
| api | Vitest + supertest | e2e against docker Postgres/Redis: ingest idempotency, /events dedup, /query contract, 429, cache hit |
| web | Vitest + Testing Library | ShapeBadge, MetricCard states, cursor pagination hook |
| cross | `pnpm check` | root gate; CI runs it verbatim |

Fixtures: `tools/seed.ts` output committed under `fixtures/` (deterministic,
so diffs are reviewable). Real personal transcripts are never committed —
`.gitignore` guards `*.local.jsonl` and any path under `fixtures/real/`.

## 11. Interview mapping

| artifact | rehearses |
| --- | --- |
| heap / quickselect / intervals / lru | classic DS&A rounds, with a real use each |
| path-tree rollup modes | "design an org-hierarchy metrics API" + tree traversal |
| cursor codec + /query pagination | API design; offset-vs-keyset follow-up |
| sliding-window guard | rate limiter — a top-5 system-design warmup |
| ingest watermarks + insertId dedup | idempotency / at-least-once — the Span interview's home turf |
| shape classifier | feature-engineering conversation; Span's own vocabulary |
| DESIGN.md | the system-design round, verbatim |
| shadcn + TanStack dashboard | React round: server state, tables, states, composition |
| outbox → Kafka → Python scrubber | event-driven design; the dual-write question; Span's own receipt→inspect→store pipeline, retold first-hand |
| BullMQ job spine | "how do you use Redis?" — jobs + cache + rate limit, with retry/backoff/failed-queue story |
| Airbyte→Dagster marts + custom CDK connector | data-pipeline/ETL round: sync modes, partitions, backfills, idempotent re-materialization — in Python |
| digest + /ask | "have you integrated LLMs?" — yes, twice, with structured tool-use, cost caps, and a privacy boundary |
| obs stack + budgets + stress.mjs | SRE round: RED metrics, SLO-style budgets, load verification |
| kind + k3s-on-EC2 Flux loop | platform round: GitOps principles run on real AWS; EKS mapping articulated |
| OIDC → ECR → Flux pipeline | CI/CD round: no-static-keys, no-cluster-creds-in-CI |

## 12. Build order checklist

- [ ] T1.1 workspace · T1.2 docker · T1.3 core · T1.4 api · T1.5 web · T1.6 CI
- [ ] T2.1 migration · T2.2 parser/assembler · T2.3 scanner+importer ·
      T2.4 /events · T2.5 hook installer
- [ ] T3.1 heap · T3.2 intervals · T3.3 quickselect · T3.4 path-tree ·
      T3.5 sliding-window · T3.6 lru · T3.7 cursor · T3.8 shape
- [ ] T4.1 catalog · T4.2 /query · T4.3 cache+ratelimit · T4.4 metadata
- [ ] T5.1 data layer · T5.2 Overview · T5.3 Project · T5.4 Session ·
      T5.5 states
- [ ] T6.1 DESIGN.md
- [ ] T7.1–T7.4 Kafka + scrubber · T8.1–T8.3 Airbyte/Dagster ELT
- [ ] T9.1–T9.6 observability + verifiers
- [ ] T10.1–T10.4 kind + EC2-k3s/Flux · T11.1–T11.4 CI/CD
- [ ] T12.0–T12.3 LLM plumbing + digest + Ask + MCP server
- [ ] OTEL receiver (any time after phase 9's metrics exist)
- [ ] SQL quality pass: the builders in `query.sql.ts` and the sessions list
      are already pure `{text, params}` functions — pin them with golden-SQL
      snapshot tests, then add an `EXPLAIN (ANALYZE, BUFFERS)` review script
      against the real DB and wire it into M5's `api-bench.mjs`. First finding
      already in hand: `/sessions` orders by `extract(epoch from started_at)`,
      which defeats the `sessions(started_at)` index (seq scan + top-N sort
      per page) — sort the raw column, keep `extract` only for cursor values.
- [ ] M3 perf/idiom debt: in-process watermark-keyed cache for the projects
      list (`resolveProjects()`/`list()` re-select all projects per filtered
      request); `WATERMARK_TTL_MS` through ConfigService, not bare
      `process.env` at module load; a stated + benched row-volume ceiling for
      `focus.time` (loads every tool call in range); `init.sh` asserts the
      process on :3001 was built from HEAD (bit M3 AND M4 — the rule alone
      does not prevent it; make it code).
- [ ] M4 perf/idiom debt: code-split the 1.08 MB web bundle when M5's
      size-limit budget lands (Recharts is most of it); say "long calls are
      clipped to their hour" on the focus heatmap (its total under-reports
      the KPI by ~4% — accepted in DECISIONS, disclose it on screen);
      leaf-only rollup ships every leaf id in one IN filter (64 KB body cap
      ≈ 1,100 ids — a server-side LEAVES_OF op if a machine ever has that
      many); `projects.path` collisions dedupe to the first id in the tree
      (0 rows affected today; migration 0002 explains why paths can collide).
- [ ] M6 debt: obs-admin has NO asserting browser layer — ui-spec gates only
      the web app, and every M5 review blocker was a rendered-page defect;
      `apps/api/test/query.e2e.test.ts` is 983 lines vs the 500-line rule;
      outbox rows are kept forever by design (insert_id is the dedup index) —
      revisit retention when `events` gets a policy; the debug trace spine
      (docs/debugging.md) has now slipped M5→M6→M7.
