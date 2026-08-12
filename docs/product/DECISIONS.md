# Decisions log

Append-only. One line per decision made under the
[07-agent-runbook.md](07-agent-runbook.md) protocol, newest last. Sections
`## Conflicts`, `## Spec issues`, `## Blocked`, `## Awaiting maintainer`
are created on first use.

Format: `- YYYY-MM-DD M<milestone>: <decision> — <one-line reason>.`

<!-- entries below -->

- 2026-08-12 M0: TypeScript 5.9.3 repo-wide (npm latest is 7.0.2) — Nest CLI pins 5.9.3 and Nest DI needs legacy decorator metadata; the TS7 native compiler is too new a jump for that. Revisit when Nest supports it.
- 2026-08-12 M0: Vitest 4.1.10 (spec table says "Vitest 3") — spec marks version pins as minimums; 4.x is current stable per `npm view`.
- 2026-08-12 M0: Postgres host port 5434, Redis 6381 (spec: 5433/6380) — both spec ports are already bound by the maintainer's running `base` compose stack; stopping it is not ours to do. All connection strings flow from env, nothing else changes.
- 2026-08-12 M0: shadcn preset resolved non-interactively: `init -t vite -b radix -p rhea` (runbook's preferred Rhea; preset codes are plain names). Resolved config recorded in docs/ui.md.
- 2026-08-12 M0: registry-vendored code (`src/components/ui/**`, `src/components/blocks/**`, `src/hooks/**`) exempt from `no-arbitrary-value` + react-refresh lint — it is canonical shadcn output that `shadcn add` re-clobbers; the gate exists for code we author. M4 components leave `blocks/` when rewritten and regain the gate.
- 2026-08-12 M0: vendored third-party skills live at `apps/web/.agents/skills/` and exceed 100 lines — read the AGENTS.md cap as governing files we author under root `.agents/`; external vendored skills are inputs, not our instruction files. Skills we build (M5) will respect the cap.
- 2026-08-12 M0: root `check` also runs `pnpm -r lint` — T1.5 requires the tailwind lint in `pnpm check`; packages without a lint script are skipped.
- 2026-08-12 M0: web app keeps its template TypeScript (~6) while api/core pin 5.9.3 — the shadcn vite template ships tsc 6 and typechecks clean; Nest is the decorator-metadata constraint, web is not.
- 2026-08-12 M1: pricing rates VERIFIED (01-domain.md §pricing invites verification): opus 5/25, sonnet 3/15, haiku 1/5, fable 10/50, mythos 10/50, legacy opus-4-1/4-0/3-opus 15/75. Cache multipliers as specified (read 0.1×, write 1.25× input, 5-min TTL). The spec's seed values (opus 15/75) are the legacy Opus-4.1-era prices and now apply only to those legacy ids.
- 2026-08-12 M1: `fable → opus rates` (01-domain.md) NOT implemented as written — that rule presumed Fable had no published price; it now has its own (10/50, above Opus tier). Following the rule would misprice every Fable session by 2×. Verified per-model rates win over the structural fallback.
- 2026-08-12 M1: `claude-mythos` kept in the pricing table though no repo doc names it — it is a real current model id sharing Fable's pricing; an unpriced known model would silently render cost as "–".
- 2026-08-12 M1: record types observed on this machine but absent from IMPLEMENTATION §2.1's table (custom-title, mode, system, bridge-session, frame-link, pr-link, relocated, worktree-state, permission-mode) added to KNOWN_RECORD_TYPES — leaving them "unrecognized" would pin the schema-drift alarm permanently high and destroy its signal. `custom-title.customTitle` is now the preferred session title (a user-set title outranks the model's ai-title; same already-summarized category the privacy rule permits).
- 2026-08-12 M1: no `incremental` in apps/api tsconfig — a stale .tsbuildinfo after a deleted dist makes `nest build` exit 0 while emitting nothing, which reads as a successful build that produced no output.
- 2026-08-12 M2: the scan walks TWO levels, not the spec's implied one — `<project>/<uuid>.jsonl` plus `<project>/<uuid>/subagents/*.jsonl`. A single-level readdir missed 1123 of 2801 real files (40%) and zeroed sidechain attribution on every real session. A session = parent file + its subagent files, imported as one unit keyed by the PATH-derived uuid (subagent records carry their own sessionId, so records cannot be trusted for the parent key).
- 2026-08-12 M2: whole-file re-read instead of resume-from-`byte_offset` (02-data-plane §Transcript scan says reread from the stored offset). Re-assembly of the whole session is what makes the import idempotent; a partial tail cannot produce correct turn/usage attribution. `byte_offset` is still written (= size) as the shrink signal the spec uses it for. Cost measured: 2801 files in ~23s.
- 2026-08-12 M2: mtime tolerance is 1 ms, not 1 s — `to_timestamp()` round-trip loses well under a millisecond, and a 1 s window silently skips same-size rewrites inside the same second.
- 2026-08-12 M2: body size is enforced by the JSON parser (`express.json({limit})`), not a content-length check — a `Transfer-Encoding: chunked` request declares no length, so a header check is trivially bypassable (a 70 KB chunked body was accepted and stored before this).
- 2026-08-12 M2: U+0000 is stripped at the storage boundary. It is valid JSON but unstorable in Postgres text/jsonb, so without stripping any caller could turn a write endpoint into a 500 and breach the `api.error_rate_5xx: 0` budget.
- 2026-08-12 M2: the hook reduction coerces keep-listed values to scalars. Allow-listing keys alone is not a privacy boundary — a nested object on a kept key (`tool_name: {leak: "..."}`) was being stored verbatim.
- 2026-08-12 M2: `projects.path` UNIQUE dropped (migration 0002). The dir munge collapses non-alphanumeric RUNS, so `a-b` and `a--b` are distinct ids that dot to one path; the constraint would abort the second project's import. The munged dir id is the real key.
- 2026-08-12 M2: the ingest sweep runs as a BullMQ job scheduler (BullMQ 6 replaced repeatable jobs with `upsertJobScheduler`), not `setInterval` — Redis is meant to be the job spine here, and the queue is what gives retries, backoff, and a failed queue for obs-admin to show.
- 2026-08-12 M3: `/query` validation is hand-rolled, not class-validator + ValidationPipe (IMPLEMENTATION §6.0's table). 03-api.md demands four distinct error codes with "here is what IS valid" messages; the whitelist pipe emits one generic 400 and would need a custom decorator plus filter mapping per code — more machinery than the code it replaces, and the intake endpoints already validate this way.
- 2026-08-12 M3: `groupBy: project` groups by project **id** and labels rows with the leaf name. Grouping by name would be wrong on this machine's own data: 27 of 55 project dirs have the leaf name "1" (`…/data/hackernews/1`), so unrelated projects would fold into one row.
- 2026-08-12 M3: the page key is (group label, group key, bucket) and rides in the two-field core cursor as `sortKey = JSON.stringify([label, key])` — a JSON array cannot be spoofed by a label that happens to contain the delimiter.
- 2026-08-12 M3: a page's keys are resolved by one UNION query across the sources the request touches, then each source is asked for exactly that key range (`> cursor and <= last key`). The alternative — limiting each source separately and merging — makes page completeness depend on Postgres and JS agreeing on string collation.
- 2026-08-12 M3: tool-table metrics are bucketed and range-filtered on the tool call's own timestamp, not its session's start, so a call is counted in the period it happened. `session.started_at` remains available as an explicit filter field.
- 2026-08-12 M3: a `tool.name` filter is rejected (INVALID_FILTER) unless every requested metric reads tool_calls — otherwise it would silently apply to some metrics in the response and not others.
- 2026-08-12 M3: `/metadata/features` reports `llm: false` until M8 wires a provider, even when the `claude` binary is on PATH. A flag that promises a capability the server cannot serve is worse than no flag: the web app would render panels whose endpoints answer 503.
- 2026-08-12 M3: the rate limiter's counters live in an injected singleton, not in the guard. Nest builds a class-based enhancer per module that uses it, so guard-held state gave each module its own allowance — a "100/min" limit that was really 100 per module.
- 2026-08-12 M3: the cache key is namespaced by database name (`q:{db}:{version}:{hash}`, a deviation from 03-api.md's two-part key). The watermark version identifies a scan, not a dataset: two processes sharing one Redis but reading different databases collide on identical keys. Found the hard way — a previous test run's project tree answered this run's request.
- 2026-08-12 M3: `INGEST_ENABLED=false` now stops the BullMQ **worker**, not just the scheduler. Job schedulers persist in Redis and outlive the process that created them, so a leftover scheduler had the e2e app importing real transcripts into the fixture database.
- 2026-08-12 M3: e2e suites take their own Redis logical DBs (14, 15) and flush them at boot. Sharing db 0 with the dev stack is what let both of the two problems above reach the assertions.
- 2026-08-12 M3: `/metadata/projects` lists every project, including those with zero sessions in the range, so the sidebar does not reshuffle as the date window moves.
- 2026-08-12 M3: `/sessions?sort=cost` sorts a null cost as 0 (`coalesce`). NULLS LAST has no representable keyset cursor value; the cell still renders "–", never 0.
- 2026-08-12 M3 review: date validation round-trips the components through `Date.UTC` instead of trusting `Date.parse`. V8 falls back to a lenient parser for out-of-range ISO dates, so `2026-02-30` parsed fine, reached Postgres, and came back as a 500 on four endpoints — a client input must never produce INTERNAL.
- 2026-08-12 M3 review: the `/sessions` cursor payload is validated (numeric sort key, uuid id) before it reaches SQL. The cursor codec is unsigned, so decoding it proves nothing; both components are cast in SQL and a failed cast was a 500 where the contract says 400 INVALID_CURSOR.
- 2026-08-12 M3 review: a global `MediaTypeGuard` answers 415 UNSUPPORTED_MEDIA for a non-JSON Content-Type. The code was listed in 03-api.md but unreachable — `express.json` silently skips a non-JSON body, so a text/plain POST came back as VALIDATION ("Body must be a JSON object"), a misleading answer. A MISSING Content-Type still falls through to validation, so /hooks keeps its "anything that parses is 200" contract.
- 2026-08-12 M3 review: `active` is computed per response, after the cache. It is defined as a five-minute window and the cached body lives up to five minutes, so a cached `active` outlived the property it claimed.
- 2026-08-12 M3 review: `configureApp()` (bootstrap.ts) is the only place a Nest app is configured; main.ts and both e2e suites call it. A body limit or filter applied in one and not the other is a difference that makes the suite lie about the server.
- 2026-08-12 M3 review: e2e base URLs come from `TEST_DATABASE_URL`/`TEST_REDIS_URL`, which nothing mutates. Reading `DATABASE_URL` made each suite depend on which suite ran first, since they share a worker process and each rewrites it.
- 2026-08-12 M3 review: the test app calls `app.listen(0)` once. Otherwise supertest opens and closes an ephemeral server per request — a hundred listen/close cycles in the rate-limit burst, and the best explanation for an unreproducible 404 seen under load.
- 2026-08-12 M3: rate limiting keys on `req.ip` with Express's `trust proxy` off — correct while nothing sits in front of the API, but M7's K8s ingress will collapse every client into one bucket. Revisit when the ingress lands, not before.

## Conflicts

- 2026-08-12 M1: session-shape rules — IMPLEMENTATION §5 T3.8 orders one-shot before delegation, omits ToolSearch from explore-heavy, and states no min-call floors; docs/product/01-domain.md §Session shapes orders delegation first, includes ToolSearch, and sets min-5/min-4 floors. Resolved by precedence (docs/product/ wins on behavior): shape.ts implements 01-domain.

## Spec issues

- 2026-08-12 M3: 01-domain.md defines a project's `name` as the dotted path's leaf, and 03-api.md's `/query` example labels a project group with that name — but the dir munge makes the leaf useless for 27 of this machine's 55 projects (`…job.hunter.video.data.hackernews.1` → "1"), so a project-grouped chart shows five bars all labelled "1". The rows are correct (grouping is by project id); only the label is ambiguous. Built to spec; M4 must disambiguate in the UI (path in the tooltip / the tree as the selector), not in the API.
- 2026-08-12 M2: IMPLEMENTATION §2.1's verified record-type table and single-level `<project>/<session>.jsonl` layout both lag this machine's reality — 9 additional record types observed, and subagent transcripts live at `<project>/<uuid>/subagents/*.jsonl` (40% of files). Built what the data shows; details in the M1/M2 entries above.

## Awaiting maintainer

- Live hook installation: run `node --experimental-strip-types tools/install-hooks.ts --write` in YOUR OWN session after reviewing the build — the builder never touches the live `~/.claude/settings.json` (runbook Forbidden). Until then the dashboard's freshness comes from the 30s transcript scan alone.
- Phase 8 GitHub source, live flavor: needs a GitHub PAT (stub-backed run is in scope and will be built without it).
- Phase 10 T10.4 EC2 leg + Phase 11 AWS legs: need a repo remote, PAT, and an AWS account; scripts/workflows will be committed with `if:` guards, not executed.
