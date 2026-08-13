# Build protocol (standing rules — survive compaction; kickoff prompts do not)

## Current milestone

**M8 PASSED** (2026-08-13). **M9 IN PROGRESS**: T10.1 + toolbox merged (PRs #3,
#6); T10.2 on `m9-t10.2-gitops-loop` (Gitea + bootstrap + Envoy Gateway, Ready).
**T10.3 NEXT**: app Dockerfiles, the `apps` Kustomization, image automation —
tag push rolls the cluster, no kubectl. Carried: LLM opt-in env var; /otel/v1/*
promised but unserved (review-2a/3b). Update at every transition — the anchor.

## Session ritual (after every resume/compaction, before new work)

1. `pwd`; `git log --oneline -20`; `git status`.
2. Read `temp/SCRATCH.md` + `gates.json` (`pnpm gates`).
3. `./init.sh`, then `pnpm ci-local` — the gate CI runs, before new work.

## Gate ledger rule

- `gates.json` is the only done-tracker; a gate flips ONLY via `node
  scripts/gates.mjs pass <id>` after a real run writes `gates/<id>.txt`.
- Never remove, weaken, or hand-edit gates or tests to go green — fix the
  code, or log `## Blocked` in DECISIONS.md and move on.
- One T-task at a time: implement → verify → commit → next.
- Milestone end: `.agents/skills/gate-review/SKILL.md` IS the protocol —
  fresh-context reviewer, repeat until FLIP, evidence refreshed at HEAD first.

## Decision protocol (never stop to ask)

1. Resolve by precedence: AGENTS.md → docs/product/ → IMPLEMENTATION.md →
   study tracks.
2. Still open → smallest reasonable option (boring > clever, library default
   > custom, less code > more).
3. Append to docs/product/DECISIONS.md ABOVE `## Conflicts` — a bare `>>`
   appends into the last section and misfiles it. Entries state WHY, not just
   what; the long-form house style is deliberate.
4. Continue. No TODO questions in code.

## Scratch state

- `temp/SCRATCH.md` = session STATE, cap 100 — delete before adding.
  `docs/temp/` = gitignored research, uncapped, PROMOTE-OR-PERISH: what a
  later milestone needs moves to docs/ before the task ends (the OIDC fact
  nearly stayed in a file that does not ship — M10). Durable → DECISIONS.md,
  BUILDLOG.md, docs/, code. Never MEMORY.md (AGENTS.md).
- Subagents: `model: opus`, one task each, reporting what they looked at.

## Forbidden (canonical: docs/product/07-agent-runbook.md; others point at it)

- History rewrites, force-push, pushing to `main` (protected — branch + PR).
  Push/PR to origin allowed (maintainer, 2026-08-13); `pnpm privacy:history`
  before a branch's first push. Paid API calls stay forbidden — claude-cli
  plan-billed is the sanctioned path.
- `node tools/install-hooks.ts --write` against the LIVE
  `~/.claude/settings.json` — temp copies only (a live hook poisons builds).
- Committing transcript-derived data (`pnpm privacy`); editing
  docs/product/* except DECISIONS.md and an authorized runbook amendment.
- ASK FIRST — a spec line is not session authorization: anything installed
  OUTSIDE the repo (global binary, cluster, system service, tap). State
  what/where/size/how to undo, then WAIT (M7 stood up an 8 GB kind cluster on
  a spec line). Vendor telemetry off before first invocation.

## Efficiency rules (M3–M10 retros — the loops that cost real time)

- Test isolation is step zero: fresh DB + own flushed Redis logical db; seed
  fixtures, `finally` cleanup (M3). Redis job SCHEDULERS outlive the process —
  an exact-count test needs the timer OFF, not slowed (M10).
- A check saying "every X" ENUMERATES X from the source that SERVES X, not
  one with an opt-out (M8: an OpenAPI doc could not see the unguarded route;
  M10: one capped file checked of many); fix invariants at every CONSUMER.
- A standing-RULE change updates EVERY file stating the rule, one commit —
  grep first (the push amendment missed the very runbook it amended — M10).
- Live smoke: the port serves a HEAD build against a MIGRATED db; a probe
  counts only once one sampled response is 2xx and the handler read; restart
  after a load test; `docker info` when a port hangs (M3/M4/M6).
- Exit codes die in pipes, and the SHAPE is the rule, not the warning:
  `cmd > /tmp/x.log 2>&1; echo EXIT=$?` — violated twice in M10 with the
  warning in context. Hand-parsed connection URLs drop parts silently (M5).
- Verifiers mirror the app's semantics: import the module, read the rendered
  page, never regex-parse source; assert shared assumptions FIRST (timezone,
  units, keys) and, on a LIVE source, what survives concurrent writes (M4-M7).
- Prefer Edit/Write over shell rewrites; derive expectations in code.
- Unit fakes pin YOUR contract, not the library's — every third-party call
  gets one run against the real dependency (a faked seek() passed where the
  real one takes a TopicPartition); a drill probes EVERY process left alive.
- A new check counts only once SEEN red (M4/M5); never loosen an assertion in
  the commit changing what it asserts; review rewrites get a test in that
  commit; quoted spec copy asserted verbatim or the divergence logged (M8).
- A fixture generated FROM the implementations proves only what it SAMPLES —
  fuzz for divergence classes (M6: 8 green, 7/15 diverged).
- Layout truth lives in the real browser (jsdom has none): docs/ui.md
  §Rendered-page invariants — geometry, positive preconditions, every state.
- A gate SUPPLIES its own dependencies. A pass that borrows ambient state
  proves nothing — `pnpm check` used a gitignored .env and a dev broker; it
  had never run on a clean machine (M10). Rehearse CI by REMOVING the state.
  A slow runner reports real cost: a 5s timeout was a 30x rebuild, no budget.
- CI is a wrapper: steps live in `scripts/ci-local.mjs`, the workflow calls
  it, `pnpm ci-parity` fails on CI-only logic and macOS-only import casing.
- Commit before every risky step (conventional + co-author line); one
  BUILDLOG line per session. This file lives AT its cap: adding a lesson
  means graduating a stale one to a skill or doc, keeping a pointer here.
