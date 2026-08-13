# Build protocol (standing rules — survive compaction; kickoff prompts do not)

## Current milestone

**M5 PASSED** (2026-08-12) — obs stack, budgets board, stress.mjs, skills;
five review rounds, four found real measurement defects. **M6 next**:
Kafka + Python scrubber, the redaction test, catalog pending→live. Update
this pointer at every transition; it is the resume anchor after compaction.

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

## Efficiency rules (M3–M5 retros — the loops that cost real time)

- Test isolation is step zero, not a fix: fresh DB + own flushed Redis
  logical db BEFORE the first e2e (shared state cost ~15 rounds in M3).
- All fixture rows go in the seed; each test reads its own window;
  mid-test inserts clean up in `finally` — cleanup placed after an
  assertion poisons the suite at first failure.
- A gate saying "every X" gets a test that ENUMERATES X from the source
  of truth — hand-listed inventories missed members in M3 and M4.
- Live smoke: assert the port serves a HEAD build (stale servers bit M3
  AND M4); after a load test, restart before probing error paths. A hung
  port is often a stopped Docker daemon — `docker info` before debugging;
  servers run via run_in_background, never nohup + sleep chains.
- Two scenarios that must differ but print identical numbers: one is
  measuring the wrong thing — the "cold" bench passed ?fresh=1, a param
  /query ignores, and timed the cache. Read the handler before the bench.
- Hand-parsed connection URLs drop components silently; unit-test every
  part — BullMQ config kept REDIS_URL's host+port, lost its logical db,
  and every test suite's jobs landed in the dev queue (M5).
- Prefer Edit/Write over shell/python rewrites: external edits re-inject
  whole files into context (pure token cost).
- Derive expectations from fixtures in code — hand-computing was wrong twice.
- A new check counts only once you have SEEN it red: break the thing and
  watch it fail — two M4 checks passed vacuously until proven.
- Never loosen an assertion in the commit that changes what it asserts —
  an exact-match test regexed down hid a copy drift the same hour.
- Anything rewritten during review gets a test pinning its semantics in
  the same commit: the freshness line shipped wrong twice, untested twice.
- Semantics core already defines are imported, never re-derived — the
  web reinvented leaf-only as EQ and blanked every interior node.
- Before spawning the milestone reviewer: every check the acceptance
  block NAMES (a grep, a budget, a script) exists as runnable code — two
  spec-named tripwires simply didn't exist in M4.
- Quoted spec copy is pasted and asserted verbatim, never paraphrased.
- Layout-dependent behavior (virtualization, scroll, sizes) is asserted
  in the browser verifier — jsdom has no layout; stubbing it wastes rounds.

## Cadence

- Commit before every risky step; conventional messages + the co-author
  line. Milestone commits list the gates passed.
- Append one line per work session to docs/product/BUILDLOG.md
  (date, milestone, what changed, gate status, token cost if known).
