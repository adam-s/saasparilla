# 00 — Product definition

This directory is the **complete product specification** for saasparilla. It
describes WHAT gets built — every behavior, screen, endpoint, and format — in
enough detail that a coding agent can build it end-to-end without asking the
maintainer questions. HOW to build it (stack, tasks, phase order) stays in
[../IMPLEMENTATION.md](../IMPLEMENTATION.md).

**Precedence when documents disagree:**

1. [AGENTS.md](../../AGENTS.md) hard rules — always win.
2. `docs/product/` — wins on any question of *behavior* (what the product
   does, shows, returns, or refuses).
3. `docs/IMPLEMENTATION.md` — wins on *construction* (stack, build order,
   file layout, task sequencing).
4. The study tracks (`docs/kafka.md` etc.) — advisory best practice.

If a needed decision appears in none of them, the builder follows the
decision protocol in [07-agent-runbook.md](07-agent-runbook.md): make the
smallest reasonable choice, log it in [DECISIONS.md](DECISIONS.md), continue.

## What saasparilla is

**A personal engineering-intelligence platform that measures the
maintainer's own Claude Code usage.** It ingests the session transcripts and
live hook events that Claude Code (CLI and VSCode extension) already writes
on this machine, turns them into durable metrics in Postgres, and serves
three surfaces: two web applications and an **MCP server** (so Claude Code
itself can query the usage it generates) — a **usage dashboard** (what did
my AI-assisted work look
like?) and an **observability admin dashboard** (is the platform itself
healthy and fast?). It is Span.app's product category at N=1, built as
interview preparation — so every component is deliberately explainable.

## The user

Exactly one: the maintainer, on this machine, in a browser, with no login.
They are a developer who runs Claude Code daily across many projects under
`~/Projects` and wants to understand their own usage the way Span shows an
engineering org its teams' usage.

## The questions the product answers

Each of these must be answerable from the shipped UI in ≤2 clicks:

1. How many tokens (and estimated dollars) did I spend this week/month, and
   is that up or down?
2. Which projects consume my Claude Code time and budget?
3. What does a typical session look like — turns, tools, duration?
4. Which sessions were one-shots and which were thrash or correction loops?
5. What tools does Claude use most in my work, and how often do they fail?
6. When during the day am I actually in focused AI-assisted work?
7. How much of my token volume is cache reads vs fresh input?
8. Which models am I using, and what does each cost me?
9. Is the platform itself healthy — ingest lag, API latency, cache hit
   ratio, error rate? (obs-admin)
10. Are my performance budgets currently met? (obs-admin Budgets page)
11. Did a given session succeed at what its shape suggests? (session detail
    with shape evidence)
12. What happened in the last hour, live? (hook-fed events reflected in the
    dashboard within the ingest cadence)
13. What's the story of my last week, in prose? (the LLM weekly digest)
14. Can I just ask? ("Ask your usage": a natural-language question answered
    via a generated, displayed query)
15. Can Claude Code itself query my usage? (the MCP plane — register the
    server, ask Claude about your week; no API key needed)

## Non-goals (explicit refusals — do not build these)

- **No auth, no users table, no multi-tenancy.** Local, single-user.
- **No prompt or response bodies in Postgres.** Only structural metadata
  (see [02-data-plane.md](02-data-plane.md) §Privacy). The one stored piece
  of derived text is the session title Claude Code itself generates.
- **No prompt, code, or tool content ever leaves the machine.** The ingest
  and query paths call no external APIs. The two **opt-in LLM features**
  (digest, Ask) send *aggregate structural metadata only* — metric numbers,
  project names, shape counts — to Claude, and exist only when an LLM
  provider is available: **the `claude` CLI on PATH (plan-billed, the
  default — zero API spend)** or an `ANTHROPIC_API_KEY`. With neither, the
  product runs identically minus those two panels. (Dep installs and the
  phase-10/11 cloud legs are build-time concerns, gated in the runbook.)
- **No mobile layouts.** Desktop browser ≥1280px is the target; the app
  must merely not break at 1024px.
- **No timezone configurability.** One documented timezone rule
  ([01-domain.md](01-domain.md) §Time) — correct for one user on one
  machine.
- **No real-time websockets.** Freshness = ingest cadence (30s); the UI
  polls where specified.
- **No editing or deleting data from the UI.** Read-only product; data
  management is `pnpm` scripts.
- **No chart library beyond the specified ones.** shadcn/Recharts + the two
  hand-drawn SVG components. No D3, no ECharts in v1.

## Glossary (canonical vocabulary — use these words everywhere)

| term | meaning |
| --- | --- |
| **session** | one Claude Code conversation = one transcript JSONL file, identified by its UUID |
| **turn** | one user prompt and everything until the next user prompt: assistant output, tool calls, tool results |
| **tool call** | one `tool_use` block (Bash, Read, Edit, …) with its result, duration, and error flag |
| **sidechain** | subagent activity inside a session (`isSidechain: true`); counted into session totals, never into turns |
| **shape** | the classified pattern of a session: one-shot, delegation, explore-heavy, correction-loop, thrash, hand-holding, other |
| **focus time** | merged coverage of tool-activity intervals — the time Claude was actively working on your behalf |
| **project** | a directory Claude Code was run in, keyed by its munged path under `~/.claude/projects` |
| **insertId** | caller-supplied idempotency key on every event write; duplicates are silently absorbed |
| **watermark** | per-file byte offset + mtime that lets ingest resume incrementally |
| **ingest lag** | now minus the newest transcript modification already reflected in Postgres |
| **scrubber** | the Python Kafka consumer that inspects every event (body-strip + secret redaction) before it reaches Postgres — our miniature of Span's TruffleHog stage |
| **digest** | the weekly LLM-written prose summary of usage, stored and shown on Overview |
| **mart** | a Dagster-materialized analytics table (`analytics.mart_*`) rebuilt per day-partition, never incremented |
| **MCP plane** | the product's Model Context Protocol server (`/mcp`): the query surface exposed as tools an LLM client calls — no API key involved |
| **budget** | a named numeric performance threshold in `perf/budgets.json`; displayed, asserted, and CI-gated |

## Success criteria for v1

The product is DONE when the demo script in
[06-verification.md](06-verification.md) passes end-to-end: fresh clone →
`docker compose up -d` → `pnpm install && pnpm migrate && pnpm ingest` →
`pnpm dev` → both apps render real data from this machine, all fifteen
questions above are answerable (13–14 given an API key; 15 given an MCP
client), `pnpm check` is green, and the verifier scripts pass their
budgets.

## Document map

- [00-product.md](00-product.md) — this file: identity, non-goals, glossary
- [01-domain.md](01-domain.md) — entities, metric catalog, shapes, formats
- [02-data-plane.md](02-data-plane.md) — ingestion behavior + privacy rules
- [03-api.md](03-api.md) — every endpoint, schema, and error
- [04-web-app.md](04-web-app.md) — the dashboard, screen by screen
- [05-obs-admin.md](05-obs-admin.md) — the observability admin app
- [06-verification.md](06-verification.md) — acceptance, budgets, evals, demo script
- [07-agent-runbook.md](07-agent-runbook.md) — autonomous build protocol
- [DECISIONS.md](DECISIONS.md) — append-only log of builder decisions
