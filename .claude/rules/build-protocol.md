# Build protocol (standing rules — survive compaction; kickoff prompts do not)

## Current milestone

**M8 PASSED** (2026-08-13, three review rounds — two DO NOT FLIP). **M9 NEXT**:
T10.1-T10.3, tag push rolls the cluster, no kubectl. Carried in (DECISIONS
review-2a/3b): an LLM opt-in env var, and /otel/v1/* promised but unserved.
Update this pointer at every transition — the resume anchor after compaction.

## Session ritual (after every resume/compaction, before new work)

1. `pwd`; `git log --oneline -20`; `git status`.
2. Read `temp/SCRATCH.md` + `gates.json` (`pnpm gates`).
3. `./init.sh`, then `pnpm ci-local` — the gate CI runs, before new work.

## Gate ledger rule

- `gates.json` is the only done-tracker. A gate flips ONLY via
  `node scripts/gates.mjs pass <id>` after `gates/<id>.txt` is written by a
  real verifier run.
- Never remove, weaken, or hand-edit gates or tests to go green — fix the
  code, or log `## Blocked` in DECISIONS.md and move on.
- One T-task at a time: implement → verify → commit → next.
- Milestone end: fresh-context Opus 5 subagent reviews the diff against the
  gate list BEFORE flipping, and REPEAT until it says FLIP — every finding
  after round 1 has lived inside a previous round's fix (M7 six, M8 three).
  Refresh `gates/<id>.txt` from runs at HEAD as the LAST step first.

## Decision protocol (never stop to ask)

1. Resolve by precedence: AGENTS.md → docs/product/ → IMPLEMENTATION.md →
   study tracks.
2. Still open → smallest reasonable option (boring > clever, library default
   > custom, less code > more).
3. Append one line to docs/product/DECISIONS.md ABOVE `## Conflicts` — a bare
   `>>` appends into the last section and misfiles it.
4. Continue. No TODO questions in code.

## Scratch state

- ONE scratch file: `temp/SCRATCH.md`, hard cap 100 lines — delete before
  adding. Durable knowledge → DECISIONS.md, BUILDLOG.md, ci.md, or code. No
  out-of-repo memory (AGENTS.md: never MEMORY.md).
- Subagents: `model: opus`, one task each, reporting what they looked at.

## Forbidden (full list in docs/product/07-agent-runbook.md)

- History rewrites, force-push, pushing to `main` (protected — branch + PR).
  Push/PR to the private origin ARE allowed (maintainer, 2026-08-13); run
  `pnpm privacy:history` before a branch's first push. Paid API calls stay
  forbidden — claude-cli plan-billed is the sanctioned path.
- `node tools/install-hooks.ts --write` against the LIVE
  `~/.claude/settings.json` — temp copies only (a live hook poisons builds).
- Committing transcript-derived data (`pnpm privacy`); editing
  docs/product/* except DECISIONS.md and an authorized runbook amendment.
- ASK FIRST — a spec line is not session authorization: anything installed
  OUTSIDE the repo (global binary, cluster, system service, tap). State
  what/where/size/how to undo, then WAIT (M7 stood up an 8 GB kind cluster on
  a spec line). Vendor telemetry off before first invocation.

## Efficiency rules (M3–M7 retros — the loops that cost real time)

- Test isolation is step zero: fresh DB + own flushed Redis logical db before
  the first e2e; fixture rows in the seed, mid-test inserts clean up in
  `finally` (M3). Redis job SCHEDULERS outlive the process — a test asserting
  an exact count needs the timer OFF, not slowed (M10).
- A check saying "every X" ENUMERATES X from the source that SERVES X, not
  one with an opt-out (M8: an OpenAPI doc could not see the unguarded route;
  M10: one capped file checked of many); fix invariants at every CONSUMER.
- Live smoke: the port serves a HEAD build against a MIGRATED db; a probe
  counts only once one sampled response is 2xx and the handler read; restart
  after a load test; `docker info` when a port hangs (M3/M4/M6).
- Exit codes die in pipes — redirect to a file; hand-parsed connection URLs
  drop parts silently (M5).
- Verifiers mirror the app's semantics: import the module, read the rendered
  page, never regex-parse source; assert shared assumptions FIRST (timezone,
  units, key identity) and, against a LIVE source, the invariant that
  survives concurrent writes (M4/M5/M7).
- Prefer Edit/Write over shell rewrites; derive expectations in code.
- Unit fakes pin YOUR contract, not the library's — every third-party call
  gets one run against the real dependency (a faked seek() passed where the
  real one takes a TopicPartition); a drill probes EVERY process left alive.
- A new check counts only once you have SEEN it red (M4/M5); never loosen an
  assertion in the commit that changes what it asserts; anything rewritten
  in review gets a test there; quoted spec copy is asserted verbatim or the
  divergence is logged (M8).
- A fixture generated FROM the implementations proves only what it SAMPLES —
  fuzz for divergence classes (M6: 8 green, 7/15 diverged).
- Layout truth lives in the real browser (jsdom has none): docs/ui.md
  §Rendered-page invariants — geometry measured, positive preconditions,
  every state, seen red (all five M5 rounds).
- A gate SUPPLIES its own dependencies. A pass that borrows ambient state
  proves nothing — `pnpm check` used a gitignored .env and a dev broker, so
  it had never run on a clean machine (M10, three CI reds). Rehearse CI by
  REMOVING the state. A slow runner reports real cost: that 5s timeout was a
  30x formatter rebuild, not a budget.
- CI is a wrapper: steps live in `scripts/ci-local.mjs`, the workflow calls
  it, `pnpm ci-parity` fails on CI-only logic and macOS-only import casing.
- Commit before every risky step (conventional + co-author line); one
  BUILDLOG line per work session.
