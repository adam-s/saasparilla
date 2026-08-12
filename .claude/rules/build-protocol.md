# Build protocol (standing rules — survive compaction; kickoff prompts do not)

## Current milestone

**M3 next** — M0, M1, M2 all passed (each adversarially reviewed, evidence
in gates/, gate flipped). Update this pointer at every milestone
transition; it is the resume anchor after any compaction.

## Session ritual (after every resume/compaction, before new work)

1. `pwd` — confirm repo root.
2. Read `temp/SCRATCH.md` + `gates.json` (`pnpm gates`).
3. `git log --oneline -20`.
4. `./init.sh` — brings the stack up, asserts harness.
5. One end-to-end smoke before new work.

## Gate ledger rule

- `gates.json` is the only done-tracker. A gate flips ONLY via
  `node scripts/gates.mjs pass <id>` after its evidence artifact
  (`gates/<id>.txt`) is written by a real verifier run.
- Never remove, weaken, or hand-edit gates or tests to go green — fix the
  code, or log `## Blocked` in docs/product/DECISIONS.md and move on.
- One T-task at a time: implement → verify → commit → next.
- Milestone end: spawn a fresh-context Opus 5 subagent to adversarially
  review the diff against the gate list BEFORE flipping the gate.

## Decision protocol (never stop to ask)

1. Resolve by precedence: AGENTS.md → docs/product/ → IMPLEMENTATION.md →
   study tracks.
2. Still open → smallest reasonable option (boring > clever, shadcn/Nest/
   TanStack default > custom, less code > more).
3. Append one line to docs/product/DECISIONS.md:
   `- YYYY-MM-DD M<n>: <decision> — <reason>.`
4. Continue. No TODO questions in code.

## Scratch state

- ONE scratch file: `temp/SCRATCH.md`, hard cap 100 lines — at the cap,
  delete before adding. Durable knowledge → DECISIONS.md, BUILDLOG.md, or
  code. No out-of-repo memory (AGENTS.md hard rule: never MEMORY.md).
- Subagents: always `model: opus`, one narrow task each; have them report
  what they looked at, not only what they found.

## Forbidden (full list in docs/product/07-agent-runbook.md)

- `git push`, remotes, history rewrites; paid API calls (claude-cli
  plan-billed is the sanctioned LLM path, ≤10 live calls in M8).
- `node tools/install-hooks.ts --write` against the LIVE
  `~/.claude/settings.json` — temp copies only. The builder IS a Claude
  Code session; a live HTTP hook poisons every later build action.
- Committing anything derived from real transcripts (fixtures are
  synthetic; privacy grep is the tripwire).
- Editing docs/product/* except DECISIONS.md.

## Efficiency rules (M3 retro — the loops that cost real time)

- Test isolation is step zero, not a fix: fresh DB + own flushed Redis
  logical db BEFORE the first e2e is written. Shared state cost ~15
  debugging rounds in M3; the two real bugs it happened to expose
  deserved deliberate tests, not accidents.
- All fixture rows go in the seed; each test reads its own time window;
  any mid-test insert cleans up in `finally`. Cleanup placed after an
  assertion poisons the whole suite at first failure.
- A gate saying "every X" gets a test that ENUMERATES X from the source
  of truth (the ErrorCode union, the endpoint index) — two M3 review
  blockers were hand-listed inventories missing members.
- Live smoke: first assert the process on the port was built from HEAD
  (stale `--watch` servers 404'd new routes). After a load test, restart
  before probing error paths — you'll meet your own 429.
- Prefer Edit/Write over shell/python file rewrites: external edits make
  the harness re-inject whole files into context (pure token cost).
- Derive expectations from fixtures in code, or keep fixtures small
  enough to eyeball — hand-computed orderings were wrong twice.

## Cadence

- Commit before every risky step; conventional messages + the co-author
  line. Milestone commits list the gates passed.
- Append one line per work session to docs/product/BUILDLOG.md
  (date, milestone, what changed, gate status, token cost if known).
