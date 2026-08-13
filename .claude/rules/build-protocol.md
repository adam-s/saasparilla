# Build protocol (standing rules — survive compaction; kickoff prompts do not)

## Current milestone

**M8 PASSED** (2026-08-13, after THREE review rounds — two DO NOT FLIP).
**M9 NEXT**: T10.1-T10.3 — tag push rolls the cluster, no kubectl. Carried
into it: an explicit LLM opt-in env var (the provider auto-detects `claude` on
PATH and spent ~12 calls against a cap of 10), and 03-api.md's endpoint index
promising /otel/v1/* the router does not serve. Update this pointer at every
transition — it is the resume anchor after compaction.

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
- ASK FIRST — a spec line is not session authorization: anything installed
  OUTSIDE the repo (global binary, cluster, system service, Homebrew tap).
  State what/where/how big/how to undo, then WAIT (M7 stood up an 8 GB kind
  cluster on a spec line). Vendor telemetry off before first invocation.

## Efficiency rules (M3–M7 retros — the loops that cost real time)

- Test isolation is step zero: fresh DB + own flushed Redis logical db
  before the first e2e; fixture rows live in the seed, mid-test inserts
  clean up in `finally` (M3, ~15 rounds).
- A check saying "every X" ENUMERATES X from the source of truth, and an
  invariant fix greps every CONSUMER first — hand lists missed members in
  M3/M4/M5, and api.error_rate_5xx had three consumers (M5).
- Live smoke: the port serves a HEAD build against a MIGRATED db; a probe
  counts only once ONE sampled response is verified 2xx and the
  handler/cache read; restart after a load test; `docker info` when a port
  hangs (M3/M4/M6 — init.sh migrates now).
- Exit codes die in pipes — `${PIPESTATUS[0]}` or redirect to a file; and
  hand-parsed connection URLs drop parts silently, so unit-test every part
  (a 22/23 FAIL printed "exit: 0"; BullMQ lost the logical db — M5).
- Verifiers mirror the app's semantics: import the module, read the
  rendered page, never re-derive or regex-parse source; assert shared
  assumptions FIRST (timezone, units, key identity) and, against a LIVE
  source, the invariant that survives concurrent writes (a UTC mart vs
  local buckets; a row count vs a running ingest — M4/M5/M7).
- Prefer Edit/Write over shell rewrites — re-injecting files is pure
  token cost; derive expectations from fixtures in code, not by hand.
- Unit fakes pin YOUR contract, not the library's — every third-party call
  gets one run against the real dependency (a faked seek() passed while the
  real one takes a TopicPartition); a failure drill ends by probing EVERY
  process left alive (that caught the API dying on a PG restart — M6).
- A new check counts only once you have SEEN it red (vacuous passes in M4
  and M5); never loosen an assertion in the commit that changes what it
  asserts; anything rewritten during review gets a test in that same
  commit; quoted spec copy is asserted verbatim, never paraphrased.
- A fixture generated FROM the implementations proves they agree on what it
  SAMPLES and nothing else — fuzz the contract for divergence classes and
  promote each (M6: 8 green cases, 7 of 15 fuzzed inputs diverged).
- Layout truth lives in the real browser (jsdom has none): UI work follows
  docs/ui.md §Rendered-page invariants — geometry measured, positive
  preconditions, every state, seen red (all five M5 rounds; zero in units).

## Cadence

- Commit before every risky step (conventional + co-author line; milestone
  commits list gates passed); one BUILDLOG line per work session.
