# Build protocol (standing rules — survive compaction; kickoff prompts do not)

## Current milestone

**M6 BUILT, GATE NOT FLIPPED** (2026-08-13): T7.1–T7.4 + the catalog flip
committed, evidence in gates/M6.txt; only the review round is left. **M7
next**: Airbyte + Dagster ELT. Update this pointer at every transition —
it is the resume anchor after compaction.

## Session ritual (after every resume/compaction, before new work)

1. `pwd`; `git log --oneline -20`.
2. Read `temp/SCRATCH.md` + `gates.json` (`pnpm gates`).
3. `./init.sh` — stack up, DB migrated, harness asserted.
4. One end-to-end smoke before new work.

## Gate ledger rule

- `gates.json` is the only done-tracker. A gate flips ONLY via
  `node scripts/gates.mjs pass <id>` after its evidence artifact
  (`gates/<id>.txt`) is written by a real verifier run.
- Never remove, weaken, or hand-edit gates or tests to go green — fix the
  code, or log `## Blocked` in docs/product/DECISIONS.md and move on.
- One T-task at a time: implement → verify → commit → next.
- Milestone end: spawn a fresh-context Opus 5 subagent to adversarially
  review the diff against the gate list BEFORE flipping the gate. Refresh
  `gates/<id>.txt` from runs at HEAD as the LAST step before spawning it —
  stale evidence alone blocked M5's fourth review.

## Decision protocol (never stop to ask)

1. Resolve by precedence: AGENTS.md → docs/product/ → IMPLEMENTATION.md →
   study tracks.
2. Still open → smallest reasonable option (boring > clever, shadcn/Nest/
   TanStack default > custom, less code > more).
3. Append one line to docs/product/DECISIONS.md, in the main log ABOVE
   `## Conflicts` — `>>` appends into the last section and misfiles it.
4. Continue. No TODO questions in code.

## Scratch state

- ONE scratch file: `temp/SCRATCH.md`, hard cap 100 lines — at the cap,
  delete before adding. Durable knowledge → DECISIONS.md, BUILDLOG.md, or
  code. No out-of-repo memory (AGENTS.md hard rule: never MEMORY.md).
- Subagents: `model: opus`, one narrow task each, reporting what they
  looked at and not only what they found.

## Forbidden (full list in docs/product/07-agent-runbook.md)

- `git push`, remotes, history rewrites; paid API calls (claude-cli
  plan-billed is the sanctioned LLM path, ≤10 live calls in M8).
- `node tools/install-hooks.ts --write` against the LIVE
  `~/.claude/settings.json` — temp copies only (a live hook poisons builds).
- Committing anything derived from real transcripts (privacy grep);
  editing docs/product/* except DECISIONS.md.

## Efficiency rules (M3–M6 retros — the loops that cost real time)

- Test isolation is step zero: fresh DB + own flushed Redis logical db
  BEFORE the first e2e (~15 rounds in M3). Fixture rows live in the seed;
  mid-test inserts clean up in `finally`, never after an assertion.
- A check saying "every X" ENUMERATES X from the source of truth — hand
  lists missed members in M3, M4, and twice in M5.
- An invariant fix greps every CONSUMER of the identifier first —
  api.error_rate_5xx had three; one-per-round cost two extra reviews (M5).
- Live smoke: the port serves a HEAD build against a MIGRATED db (bit M3,
  M4, M6 — init.sh now migrates every session); restart after a load test
  before probing error paths; a hung port is often a stopped Docker daemon
  (`docker info` first); servers via run_in_background.
- A probe counts only after ONE sampled response is verified 2xx and the
  handler/cache is read: the cold bench timed the cache in M3 AND M5.
- Exit codes die in pipes — `${PIPESTATUS[0]}` or redirect to a file (a
  22/23 FAIL printed "exit: 0" through `| tee | tail`, M5); hand-parsed
  connection URLs drop parts silently, so unit-test every part (BullMQ kept
  host+port, lost the logical db — M5).
- Verifiers mirror the app's semantics: import the module or read the
  rendered page — never re-derive, never regex-parse source (faked a
  product bug, blanked interiors, two false alarms — M4/M5).
- Prefer Edit/Write over shell rewrites — re-injecting files is pure
  token cost; derive expectations from fixtures in code, not by hand.
- Unit fakes pin YOUR contract, not the library's — every third-party
  client call gets one run against the real dependency: faked seek()
  passed while the real one takes a TopicPartition and crashed the
  consumer (M6). A failure drill ends by probing EVERY process left alive
  — that sweep caught the API dying on a Postgres restart (M6).
- A new check counts only once you have SEEN it red — break the thing or
  revert the fix and watch it fail (vacuous passes in M4 and M5).
- Never loosen an assertion in the commit that changes what it asserts;
  anything rewritten during review gets a test pinning its semantics in
  that same commit (applied unevenly in M5 until a reviewer caught it).
- Quoted spec copy is pasted and asserted verbatim, never paraphrased.
- Layout truth lives in the real browser (jsdom has none): UI work follows
  docs/ui.md §Rendered-page invariants — geometry measured, positive
  preconditions, every state, seen red. All five M5 review rounds failed
  on the rendered page; zero in unit tests.

## Cadence

- Commit before every risky step (conventional + co-author line; milestone
  commits list gates passed); one BUILDLOG line per work session.
