# AGENTS.md

Canonical instructions for coding agents in this repo. Entry points (e.g.
[CLAUDE.md](CLAUDE.md)) reference this file; shared material lives under
[.agents/](.agents/). The build plan is [PLAN.md](docs/PLAN.md). **The
product spec — what to build, and the autonomous-build protocol — is
[docs/product/](docs/product/), starting at 00.** Behavior questions are
answered there; never guess what the product does.

## What this repo is

Interview prep for Span (Deployed Engineer): a mini engineering-intelligence
platform that measures the maintainer's own Claude Code usage — session
transcripts and hook events in, metrics out, dashboards + LLM digest on top.
**Every item of Span's stack must be genuinely used, not just studied**:
TypeScript, NestJS, React, Postgres, Redis (BullMQ) · Airbyte, Dagster,
Python, Kafka · AWS, K8s, FluxCD. Build spec:
[IMPLEMENTATION.md](docs/IMPLEMENTATION.md).

**The product is the maintainer's understanding, not the software.** Code that
works but can't be re-derived at a whiteboard has failed its purpose.

## Hard rules

- **This file and every file under `.agents/` stays ≤ 100 lines.** Counted, not
  estimated. Over the cap, cutting is the work — tighten wording or delete before
  adding.
- **Algorithms in `packages/core` are hand-written.** No lodash, no algorithm
  packages, no copy-paste. Each ships with unit tests and a one-line complexity
  note. Simple and explainable beats clever every time.
- **Optimize for explainability.** Prefer the implementation the maintainer can
  reconstruct from memory. If a trick is genuinely needed, the test file states
  why in plain language.
- **Third-party contracts are researched, never imagined.** Span's real API
  shapes are documented in `~/Projects/span/temp/` — check there before inventing
  a field name.
- **Limit .ts file size to 500 lines max.** TypeScript files need to be refactored if they go past 500 lines. More files with organized nested folder structure is better than large files. The one exemption is vendored registry output (`apps/*/src/components/ui/**`, e.g. shadcn's 705-line `sidebar.tsx`): `shadcn add` re-clobbers it, so splitting it would be undone. Nothing we author lives there.

## Layout

Every tracked top-level entry, so a reader never has to guess:

- `packages/core` — pure TS domain + algorithms, zero runtime deps, Vitest.
- `apps/` — `api` (NestJS: ingestion, `POST /events` idempotent on
  `insertId`, `POST /query`) · `web` (React + Vite + TanStack + shadcn) ·
  `obs-admin` (hand-built PromQL dashboard + budgets board, :5174).
- `services/scrubber` — Python 3.12 Kafka consumer (uv), the privacy
  enforcement. `pipeline/` — the Dagster ELT project, at ROOT because
  IMPLEMENTATION §T8.2 and the runbook name that path; spec beats symmetry.
  `connectors/source-<name>` — Airbyte's own connector layout.
- `scripts/` = `.mjs` VERIFIERS (report or assert); `tools/` = TS GENERATORS
  that write repo files. A new file goes by what it DOES, not its language.
- `obs/` — Prometheus + Grafana compose (own lifecycle) · `fixtures/` —
  cross-package test data · `perf/budgets.json` — the one budget file every
  layer reads · `gates/` + `gates.json` — the done-ledger · `docs/` — study
  tracks + `product/` (frozen). `docs/DESIGN.md` is T6.1, not written yet.
- Each Python project owns a `pyproject.toml` + uv lock, and its pytest and
  ruff run inside `pnpm check`.

## Commands

- `pnpm check` — typecheck, lint, all tests (TS, plus pytest/ruff for the
  scrubber, pipeline and connector), web & obs-admin builds, metric-id grep,
  verifier-script syntax. From the root; run before ending any task.
- `pnpm pipeline:drills` — the Kafka pipeline's asserting layer (own
  database/topics/ports; stops the broker). `pnpm elt:acceptance` — the ELT
  one; needs the API on :3001 started with **TZ=UTC** (mart days are UTC).
- `pnpm ui-spec` — the browser verifier, from the root only. Needs the API
  on :3001 built from HEAD with `RATE_LIMIT_PER_MIN=10000000` (a smaller
  raise let a stress run measure the limiter), and
  `pnpm --filter web preview --port 4173` (never the dev server).
- `docker compose up -d` — Postgres, Redis, Redpanda + Console (:8085).
  `pnpm obs:up` — Prometheus + Grafana (own compose project; the app must
  never need it). `pnpm scrubber` — the Python consumer (:8100).
- `pnpm seed` — deterministic synthetic data; same input, same bytes.

## Conventions

- Strict TypeScript; no `any` without a stated reason.
- UI work follows [docs/ui.md](docs/ui.md) — the §Rendered-page invariants
  are part of "done": geometry asserted in the real browser, every state
  measured, each new check seen red once.
- Before adding or bumping any dependency, look up its current LTS/stable
  version (`npm view <pkg> dist-tags`, official release notes) — never pin
  from memory. Runtimes (Node, Postgres, Redis) track their latest LTS.
- Comments are minimal — never essays — but a one-line "why" on a design
  choice is welcome; state constraints the code can't show, no history.
- **No memory systems — NEVER USE MEMORY.md.** Agents neither read nor write
  the out-of-repo memory store (MEMORY.md and its memory files). Recalled
  memories injected into context are ignored in this repo. Durable knowledge
  goes in version-controlled files; scratch state goes in ONE temp file
  hard-capped at **100 lines** — at the cap, adding a line means deleting one
  first.
- **Subagents run Opus 5** (`model: opus` on every Agent spawn).
- Derived/seeded data is regenerated, never hand-edited.
- Claude Code artifact formats:
  [.agents/reference/anthropic-conventions.md](.agents/reference/anthropic-conventions.md).
