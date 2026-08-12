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
