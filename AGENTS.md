# AGENTS.md

Canonical instructions for coding agents here. Entry points (e.g.
[CLAUDE.md](CLAUDE.md)) reference this file; shared material is in
[.agents/](.agents/), the plan is [PLAN.md](docs/PLAN.md). **The product spec
— what to build, and the autonomous-build protocol — is
[docs/product/](docs/product/), from 00**; behavior questions are answered
there, never guessed.

## What this repo is

Interview prep for Span (Deployed Engineer): a mini engineering-intelligence
platform measuring the maintainer's own Claude Code usage — transcripts and
hook events in, metrics out, dashboards + LLM digest on top.
**Every item of Span's stack must be genuinely used, not just studied**:
TypeScript, NestJS, React, Postgres, Redis (BullMQ) · Airbyte, Dagster,
Python, Kafka · AWS, K8s, FluxCD. Build spec:
[IMPLEMENTATION.md](docs/IMPLEMENTATION.md).

**The product is the maintainer's understanding, not the software.** Code that
works but can't be re-derived at a whiteboard has failed its purpose.

## Hard rules

- **This file, `.claude/rules/`, and every file under root `.agents/` stay
  ≤ 100 lines** (`pnpm harness:assert` enumerates; `apps/*/.agents/**` exempt,
  like the `ui/` exemption below). Cutting is the work — and the budget is
  computed BEFORE the edit: `wc -l` first, adds = cuts, ONE pass, not a trim
  loop against the checker.
- **Algorithms in `packages/core` are hand-written.** No lodash, no algorithm
  packages, no copy-paste. Each ships with unit tests and a complexity note.
- **Optimize for explainability**: prefer what the maintainer can reconstruct
  from memory; if a trick is needed, its test says why.
- **Third-party contracts are READ FROM THE THING THAT SERVES THEM, before
  first use** — a CRD field (`kubectl explain`), a CLI flag (`--help`), a
  chart value (its own `values.yaml`), a marker or template (fetch the vendor
  page), Span's API shapes (`~/Projects/span/temp/`). Recall is not a source:
  when blocked, SEARCH — one unread `$imagepolicy` marker cost M9 an hour.
- **Limit .ts file size to 500 lines max.** TypeScript files need to be refactored if they go past 500 lines. More files with organized nested folder structure is better than large files. The one exemption is vendored registry output (`apps/*/src/components/ui/**`, e.g. shadcn's 705-line `sidebar.tsx`): `shadcn add` re-clobbers it, so splitting it would be undone. Nothing we author lives there.

## Layout — every tracked top-level entry, so nobody has to guess

- `packages/core` — pure TS domain + algorithms, zero runtime deps, Vitest.
- `apps/` — `api` (NestJS: ingestion, `POST /events` idempotent on
  `insertId`, `POST /query`) · `web` (React + Vite + TanStack + shadcn) ·
  `obs-admin` (hand-built PromQL dashboard + budgets board, :5174).
- `services/scrubber` — Python 3.12 Kafka consumer (uv), privacy enforcement ·
  `pipeline/` — Dagster ELT, at ROOT because IMPLEMENTATION §T8.2 says so ·
  `connectors/source-<name>` — Airbyte's own layout.
- `scripts/` = `.mjs` VERIFIERS + lifecycle drivers; `tools/` = TS GENERATORS
  writing repo files. Placement follows what a file DOES.
- `obs/` — Prometheus + Grafana compose · `fixtures/` — cross-package test
  data · `perf/budgets.json` — the one budget file every layer reads (an image
  build too) · `gates/` + `gates.json` — the done-ledger · `docs/` — study
  tracks + `product/` (frozen); `docs/DESIGN.md` is T6.1, unwritten.
- `.github/` — CI workflow (one `run:`) + `rulesets/` · `deploy/` — Kustomize
  `base/` + `infrastructure/{controllers,configs}` + `toolbox/` ·
  `clusters/local/` — Flux CRs only, no workloads · `README.md`, pointers.
- Each Python project owns a `pyproject.toml` + uv lock; its pytest and ruff
  run inside `pnpm check`, under `--locked` so a stale lock fails.

## Commands

- `pnpm ci-local` — **the gate CI runs**, own services; use it before a push.
  `pnpm check` alone skips harness/parity/privacy and passes on a laptop
  quietly lending the suite a broker.
- `pnpm check` — typecheck, lint, every test suite (TS + pytest/ruff ×3),
  both builds, metric-id grep, privacy grep, deploy lint, script syntax.
- `pnpm privacy:history` before a branch's first push — every blob, every
  commit; no transcript data, no credential ships.
- `pnpm pipeline:drills` — Kafka's asserting layer (own db/topics/ports;
  stops the broker) · `pnpm elt:acceptance` — API on :3001 with **TZ=UTC**.
- `pnpm ui-spec` — the browser verifier, root only. Needs the API on :3001
  built from HEAD with `RATE_LIMIT_PER_MIN=10000000` (a smaller raise let a
  stress run measure the limiter) + `pnpm --filter web preview --port 4173`
  (never the dev server).
- `pnpm cluster|gitops|images` — the GitOps twin (kind, registry:2, Gitea +
  `flux bootstrap`, then build→push→Flux rolls). CLIs live in
  `deploy/toolbox`, never on the host. **Driving or debugging it: read
  [.agents/skills/cluster-loop](.agents/skills/cluster-loop/SKILL.md) first.**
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
- Comments are minimal — never essays — but a one-line "why" is welcome.
- **No memory systems — NEVER USE MEMORY.md.** Agents neither read nor write
  the out-of-repo store; recalled memories are ignored. Durable knowledge goes
  in tracked files; session state in `temp/SCRATCH.md` (cap 100); research in
  `docs/temp/`, gitignored — promote or it perishes.
- **Subagents run Opus 5**; derived data is regenerated, never hand-edited.
- Artifact formats: [.agents/reference/anthropic-conventions.md](.agents/reference/anthropic-conventions.md).
