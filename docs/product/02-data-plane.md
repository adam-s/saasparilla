# 02 — Data plane

How data gets into the system, exactly. The verified source contracts
(transcript record schema, hook payloads, OTEL names) are in
[../IMPLEMENTATION.md](../IMPLEMENTATION.md) §2 — this file specifies the
*behavior* built on them.

## Sources, in priority order

1. **Transcript scan** (source of truth): `~/.claude/projects/**/*.jsonl`,
   rescanned by a BullMQ repeatable job every 30 s (bulk path — writes
   Postgres directly, not through Kafka). Override the root with env
   `CLAUDE_PROJECTS_DIR`.
2. **Hooks** (freshness): Claude Code `http` hooks POSTing to `/hooks`.
   Strictly an optimization — every fact a hook delivers must also be
   derivable from the next transcript scan.
3. **Generic events**: `POST /events` (tests, Airbyte/Dagster job
   notifications, anything else).
4. **OTEL receiver** (optional, build last): `POST /otel/v1/{metrics,logs}`.

**The event path (2 and 3) runs through Kafka by default** — receipt →
outbox → `usage-events` topic → the **Python scrubber** → Postgres — so
every event is inspected before storage, mirroring Span's documented
pipeline. `TRANSPORT=direct` (unit tests only) short-circuits topic +
scrubber but MUST apply the identical reduction/redaction functions —
behavior is transport-invariant.

**Background jobs run on BullMQ** (Redis): `ingest` (repeatable scan),
`post-process` (per-session shape + cost after upsert), `outbox-relay`,
`digest` (weekly cron). Retries with exponential backoff; exhausted jobs
land in the failed queue, which obs-admin displays and
[06-verification.md](06-verification.md) asserts empty after the demo
script.

## Privacy rules (hard product constraints)

- **Never persist prompt text, assistant text, thinking text, or tool
  input/output bodies.** Persist only: lengths (`prompt_chars`), counts,
  timestamps, tool names, error flags, durations, token numbers, model ids,
  branch names, and `tool_input.file_path` (used solely for thrash
  detection; it stays in Postgres, is never displayed as a list of files in
  v1, and appears in no API response).
- The stored session **title** (Claude Code's own `ai-title`) is the single
  exception — it is already a one-line summary and is displayed.
- Hook payloads contain `tool_input`/`tool_output`/`user_prompt`; the
  `/hooks` endpoint extracts the structural fields and **drops the bodies
  before the row is written**. The raw payload is NOT stored in
  `events.payload` for hook types — a reduced payload is (see below).
- Test fixtures are synthetic. Real transcripts never enter git
  (`.gitignore` guards; verifier greps for real project names in
  `fixtures/`).

## Transcript scan behavior

- **Walk**: every `*.jsonl` under each project directory. Per file compare
  (size, mtime) with `ingest_files`; unchanged → skip.
- **Changed file**: reread from stored `byte_offset`; if the file shrank,
  reset offset to 0 and re-import the whole session. After processing,
  store the new offset/mtime.
- **Import unit is the whole session**: re-assemble from all records and
  upsert (`sessions` upsert; delete+reinsert its `turns` and `tool_calls`
  in one transaction). Idempotent by construction — importing twice yields
  identical rows.
- **Unknown records**: parse to `{type}` and count into
  `ingest_unrecognized_records_total{record_type}`; never throw. A
  malformed JSON line is skipped and counted. An empty file logs a warning
  (silent-empty is an error smell, not a valid state).
- **Deleted transcripts** (Claude Code prunes after `cleanupPeriodDays`):
  rows in Postgres are **kept forever**. The scan never deletes.
- **The active session's own file grows constantly** — the 30 s cadence
  re-imports it cheaply (watermark hits the tail). This is how "live"
  the dashboard is without hooks.
- **Session upsert edge**: `ended_at` = last record's timestamp; an ongoing
  session simply has a recent `ended_at` and keeps extending. No "open"
  flag in v1; the UI treats `ended_at > now − 5 min` as "active" for the
  green dot in the sessions table.
- After any sweep that changed ≥1 session, bump `ingest_watermark.version`
  (cache invalidation) and set the `ingest_lag_seconds` gauge to
  `now − max(mtime ingested)`.

## `/hooks` behavior

Accepts the raw Claude Code hook JSON (any event). Processing:

1. Derive `insert_id`: PostToolUse → `tool_use_id`; Stop →
   `{session_id}:{prompt_id}:stop`; UserPromptSubmit →
   `{prompt_id}:prompt`; SessionStart → `{session_id}:start:{ts-minute}`.
2. Reduce the payload to structural fields only (drop `tool_input`,
   `tool_output`, `user_prompt`, `last_assistant_message`; keep ids, names,
   cwd, timings).
3. Insert into `events` with `type = hook.<eventCamelCase>`,
   `on conflict do nothing`.
4. Respond `200 {}` **always and fast** (<50 ms; do any heavier work
   async). The response body must never contain fields that steer Claude
   Code (`continue`, `permissionDecision`, …).

Hook events are *displayed* only as the freshness signal (they update
`ingest_lag_seconds` optimistically); metrics always come from transcript
data. Delivery is at-least-once and unordered — nothing may assume
ordering.

`tools/install-hooks.ts` manages `~/.claude/settings.json`: `--print`
(default, shows the JSON to merge), `--write` (backs up to
`settings.json.bak-<ts>`, merges non-destructively), `--uninstall` (removes
exactly our two hook entries), `--file <path>` (target an alternate file —
what tests and agent builds use). It must never touch any other key.
**Live `--write` is a maintainer action, never an agent-build one** — an
agent building this product is itself a Claude Code session governed by
that file (runbook Forbidden list has the full reasoning).

## `POST /events` behavior

Generic envelope (see [03-api.md](03-api.md)). Insert with
`on conflict (insert_id) do nothing`; respond `202 {"deduped": bool}`.
No payload reduction — callers of this endpoint are our own code and must
send only non-sensitive payloads. Max body 64 KB → `413`.

## Synthetic fixtures

`pnpm seed` (tools/seed.ts):

- Deterministic (seeded mulberry32 PRNG, constant seed `0xC0FFEE`; no
  `Date.now()` — the time origin is the constant `2026-05-01T00:00:00Z`).
- Emits 3 synthetic projects (`alpha`, `beta`, `gamma` under a fake
  `Users.demo.Projects.*` path), 90 days, ~220 sessions total with a
  realistic mix engineered to cover **every shape at least 8 times**, every
  tool category, sidechains, an interrupted session (unmatched tool_use),
  a malformed line, and an unknown record type.
- Output: `fixtures/projects/<munged>/<uuid>.jsonl` in the exact transcript
  format. Byte-identical across runs (`diff -r` clean) — goldens are
  reviewable.
- `pnpm ingest --dir fixtures/projects` loads them; plain `pnpm ingest`
  scans the real `~/.claude/projects`. Both may coexist in one database
  (fixture projects are visibly named `demo/*` in the UI tree).

## Kafka pipeline + scrubber (the default event path — behavior contract)

`/hooks` and `/events` write an `outbox` row in the intake transaction; the
BullMQ relay publishes to `usage-events` (key = session_id, else
insert_id); **`services/scrubber` (Python) consumes**, and is the
pipeline's privacy enforcement:

1. Parse into **Pydantic v2 models** (the event schemas live there —
   guardette parity: Span's proxy is FastAPI + `pydantic>=2.4.2`), then
   drop body fields (the [Privacy rules](#privacy-rules-hard-product-constraints)
   reduction — the scrubber owns it; the API's `TRANSPORT=direct` test mode
   calls the same rules ported to TS, and a shared JSON fixture asserts the
   two implementations agree).
2. Run `detect-secrets` over every remaining string (titles, branch names,
   paths); replace hits with `[REDACTED:<type>]`, increment
   `scrubber_redactions_total{secret_type}` and the event's `redactions`
   count.
3. Upsert to Postgres (`ON CONFLICT (insert_id) DO NOTHING`), enqueue
   `post-process` for the session, commit offsets after the write (batched).

Non-retriable failures (deserialization, schema violation) → `usage-events.dlt`
with provenance headers; retriable (Postgres down) → backoff + retry. DLT
depth and consumer lag surface only in obs-admin, never in the user
dashboard. Broker down: outbox accumulates and drains on recovery — no
event loss, at-least-once end to end, exactly-once effect via insert_id.

## LLM jobs (digest + ask — data-egress contract)

The `digest` job (Mon 08:00 local, BullMQ cron; also `pnpm digest`) builds
the prior week's aggregate summary — per-project tokens, cost, sessions,
shape counts, focus time, and deltas, **numbers and project names only** — stores
that exact payload in `digests.input_summary`, sends it to the Claude API,
and stores the returned prose. `/ask` sends the user's question + the
metric-catalog schema, never any row data — the LLM writes a query, the
server executes it locally. Both features run through the **LLM provider
abstraction** (IMPLEMENTATION §9 phase 12): default `claude-cli` — the
`claude -p --output-format json` shim, plan-billed, no API key, the proven
pattern from `~/Projects/job-hunter/scripts/extract-facets.mjs` — with
`anthropic-api` as the keyed alternative and `none` disabling the features.
Tests use the mock provider ([00-product.md](00-product.md) non-goals
govern).

Two MLflow-borrowed disciplines, without MLflow: **prompts are registry
entries in code** — versioned templates in `packages/core/src/prompts.ts`
(`digest-v1`, `ask-translate-v1`, `ask-answer-v1`), so a prompt change is a
reviewable diff and every call records which version ran; and **every model
call writes an `llm_calls` audit row** (tokens, latency, cost, prompt
version — never bodies). Named non-adoptions, with the reason on record:
MLflow/LangSmith-style platforms earn their keep at many-models-many-teams
scale; at two features and one maintainer, a table and a TS module answer
the same questions and stay explainable.

## OTEL receiver (build last)

`POST /otel/v1/metrics` and `/otel/v1/logs`, OTLP/HTTP JSON only
(`content-type: application/json`; protobuf → `415`). Map each data point
to an `events` row: `type = otel.metric`, insert_id =
`otel:{session.id}:{metric}:{timeUnixNano}`, payload = name, numeric value,
and the attribute allowlist `type, model, session.id` (everything else,
including `user.email` and `user.account_uuid`, is dropped — privacy rule).
Always respond `200 {"partialSuccess": {}}`. No dashboard surface in v1;
rows exist for future reconciliation against transcript-derived numbers.
