# AGENTS.md

Canonical instructions for coding agents in this repo. Entry points (e.g.
[CLAUDE.md](CLAUDE.md)) reference this file; shared material lives under
[.agents/](.agents/). The build plan is [PLAN.md](docs/PLAN.md). **The
product spec — what to build, and the autonomous-build protocol — is
[docs/product/](docs/product/), starting at 00**; behavior questions are
answered there, never guessed.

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

- **This file, `.claude/rules/`, and every file under root `.agents/` stay
  ≤ 100 lines** — counted by `pnpm harness:assert`, which enumerates them.
  `apps/*/.agents/**` is exempt: vendored or app-scoped skills, same standing
  as the shadcn `ui/` exemption below. Over the cap, cutting is the work.
- **Algorithms in `packages/core` are hand-written.** No lodash, no algorithm
  packages, no copy-paste. Each ships with unit tests and a complexity note.
- **Optimize for explainability.** Prefer the implementation the maintainer can
  reconstruct from memory; if a trick is needed, its test says why.
- **Third-party contracts are researched, never imagined.** Span's real API
  shapes are in `~/Projects/span/temp/` — check before inventing a field name.
- **Limit .ts file size to 500 lines max.** TypeScript files need to be refactored if they go past 500 lines. More files with organized nested folder structure is better than large files. The one exemption is vendored registry output (`apps/*/src/components/ui/**`, e.g. shadcn's 705-line `sidebar.tsx`): `shadcn add` re-clobbers it, so splitting it would be undone. Nothing we author lives there.

## Layout

Every tracked top-level entry, so a reader never has to guess:

- `packages/core` — pure TS domain + algorithms, zero runtime deps, Vitest.
- `apps/` — `api` (NestJS: ingestion, `POST /events` idempotent on
  `insertId`, `POST /query`) · `web` (React + Vite + TanStack + shadcn) ·
  `obs-admin` (hand-built PromQL dashboard + budgets board, :5174).
- `services/scrubber` — Python 3.12 Kafka consumer (uv), the privacy
  enforcement. `pipeline/` — the Dagster ELT project, at ROOT because
  IMPLEMENTATION §T8.2 names that path; spec beats symmetry.
  `connectors/source-<name>` — Airbyte's own connector layout.
- `scripts/` = `.mjs` VERIFIERS (report or assert); `tools/` = TS GENERATORS
  that write repo files. A new file goes by what it DOES, not its language.
- `obs/` — Prometheus + Grafana compose (own lifecycle) · `fixtures/` —
  cross-package test data · `perf/budgets.json` — the one budget file every
  layer reads · `gates/` + `gates.json` — the done-ledger · `docs/` — study
  tracks + `product/` (frozen). `docs/DESIGN.md` is T6.1, not written yet.
- `.github/` — the CI workflow (a wrapper: one `run:` step) + `rulesets/`,
  branch protection as code · `deploy/` — the Kustomize base (`pnpm
  deploy-lint`) · `README.md`, the front door from GitHub: pointers only.
- Each Python project owns a `pyproject.toml` + uv lock; its pytest and ruff
  run inside `pnpm check`, under `--locked` so a stale lock fails.

## Commands

- `pnpm ci-local` — **the gate CI runs**, starting its own services; use it
  before a push. `pnpm check` alone skips harness/parity/privacy and passes
  on a laptop quietly lending the suite a broker.
- `pnpm check` — typecheck, lint, all tests (TS, plus pytest/ruff for the
  scrubber, pipeline and connector), web & obs-admin builds, metric-id grep,
  privacy grep, verifier-script syntax. From the root; before ending a task.
- `pnpm privacy` · `pnpm privacy:history` (every blob in every commit —
  before a branch's first push). Nothing transcript-derived ships.
- `pnpm pipeline:drills` — the Kafka pipeline's asserting layer (own
  database/topics/ports; stops the broker). `pnpm elt:acceptance` — needs
  the API on :3001 with **TZ=UTC** (mart days are UTC).
- `pnpm ui-spec` — the browser verifier, from the root only. Needs the API
  on :3001 built from HEAD with `RATE_LIMIT_PER_MIN=10000000` (a smaller
  raise let a stress run measure the limiter), plus
  `pnpm --filter web preview --port 4173` (never the dev server).
- `docker compose up -d` — Postgres, Redis, Redpanda + Console (:8085).
  `pnpm obs:up` — Prometheus + Grafana (own compose project; the app must
  never need it). `pnpm scrubber` — the Python consumer (:8100).
- `pnpm seed` — deterministic synthetic data; same input, same bytes.

## Conventions

- Strict TypeScript; no `any` without a stated reason.
- UI work follows [docs/ui.md](docs/ui.md) — §Rendered-page invariants are
  part of "done": geometry asserted in the real browser, every state
  measured, each new check seen red once.
- Before adding or bumping a dependency, look up the current stable (`npm
  view <pkg> dist-tags`; PyPI) — never pin from memory. Runtimes track LTS.
- Comments are minimal — never essays — but a one-line "why" on a design
  choice is welcome; state constraints the code can't show.
- **No memory systems — NEVER USE MEMORY.md.** Agents neither read nor write
  the out-of-repo memory store; recalled memories are ignored here. Durable
  knowledge goes in version-controlled files; session state in `temp/SCRATCH.md`
  (cap 100); research in `docs/temp/`, gitignored — promote or it perishes.
- **Subagents run Opus 5** (`model: opus` on every Agent spawn).
- Derived/seeded data is regenerated, never hand-edited.
- Claude Code artifact formats:
  [.agents/reference/anthropic-conventions.md](.agents/reference/anthropic-conventions.md).
