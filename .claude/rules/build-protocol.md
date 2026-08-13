# Build protocol (standing rules — survive compaction; kickoff prompts do not)

## Current milestone

**M8 PASSED** (2026-08-13). **M9**: T10.1, toolbox, T10.2 merged (PRs #3/#6/#7)
and T10.3 built on `m9-t10.3-image-automation` — a tag push rolls the cluster,
no kubectl, all 4 Kustomizations Ready at 0.1.1. **NEXT: M9 gate review**, then
M10. Carried: LLM opt-in env var; /otel/v1/* promised but unserved
(review-2a/3b). Update at every transition — the anchor after compaction.

## Session ritual (after every resume/compaction, before new work)

1. `pwd`; `git log --oneline -20`; `git status`; `pnpm gates`.
2. Read `temp/SCRATCH.md`, then `./init.sh` and `pnpm ci-local` — before work.

## Gate ledger rule

- `gates.json` is the only done-tracker; a gate flips ONLY via `node
  scripts/gates.mjs pass <id>` after a real run writes `gates/<id>.txt`.
- Never remove, weaken, or hand-edit gates or tests to go green — fix the
  code, or log `## Blocked` in DECISIONS.md. One T-task: implement → verify
  → commit → next. Milestone end: `.agents/skills/gate-review/SKILL.md` IS the
  protocol — fresh reviewer, repeat until FLIP, evidence refreshed at HEAD.

## Decision protocol (never stop to ask)

1. Resolve by precedence: AGENTS.md → docs/product/ → IMPLEMENTATION.md →
   study tracks. 2. Still open → smallest reasonable option (boring > clever,
   library default > custom, less code > more).
3. Append with `pnpm decision "<text>"` (it lands above `## Conflicts`; a bare
   `>>` misfiles into the last section). Entries state WHY; long-form is the
   deliberate house style. 4. Continue. No TODO questions in code.

## Scratch state

- `temp/SCRATCH.md` = session STATE, cap 100 — delete before adding.
  `docs/temp/` = gitignored research, PROMOTE-OR-PERISH: what a later milestone
  needs moves to docs/ before the task ends (M10's OIDC fact nearly did not
  ship). Durable → DECISIONS.md, BUILDLOG.md, docs/, code; never MEMORY.md.

## Forbidden (canonical: docs/product/07-agent-runbook.md; others point at it)

- History rewrites, force-push, pushing to `main` (protected — branch + PR).
  Push/PR to origin allowed (maintainer, 2026-08-13); `pnpm privacy:history`
  before a branch's first push. Paid API calls stay forbidden — claude-cli
  plan-billed is the sanctioned path. `git checkout|switch` are DENIED by
  settings: branch with `git branch X && git symbolic-ref HEAD refs/heads/X`
  on a clean tree.
- `node tools/install-hooks.ts --write` against the LIVE
  `~/.claude/settings.json` — temp copies only (a live hook poisons builds).
  Committing transcript-derived data (`pnpm privacy`); editing docs/product/*
  except DECISIONS.md, BUILDLOG.md and an authorized runbook amendment.
- ASK FIRST — a spec line is not session authorization: anything installed
  OUTSIDE the repo (global binary, cluster, system service, tap). State
  what/where/size/how to undo, then WAIT (M7 stood up an 8 GB kind cluster on
  a spec line). Vendor telemetry off before first invocation.

## Efficiency rules (M3–M10 retros — the loops that cost real time)

- Test isolation is step zero: fresh DB + own flushed Redis logical db; seed
  fixtures, `finally` cleanup (M3). Redis SCHEDULERS outlive the process — an
  exact-count test needs the timer OFF (M10).
- A check saying "every X" ENUMERATES X from the source that SERVES X, never
  one with an opt-out (M8: an OpenAPI doc could not see the unguarded route;
  M9: an image-pin check blind to initContainers); fix at every CONSUMER.
- A standing-RULE change updates EVERY file stating it, one commit — grep
  first (M10's push amendment missed the runbook it amended).
- Live smoke: the port serves a HEAD build against a MIGRATED db; a probe
  counts only once a sampled response is 2xx and the handler read (M3/M4/M6).
- Exit codes die in pipes, and the SHAPE is the rule, not the warning:
  `cmd > /tmp/x.log 2>&1; echo EXIT=$?` — violated twice in M10 with the
  warning in context. Hand-parsed connection URLs drop parts silently (M5).
- Verifiers mirror the app's semantics: import the module, read the rendered
  page, never regex-parse source; assert shared assumptions FIRST (timezone,
  units, keys) and, on a LIVE source, what survives concurrent writes (M4-M7).
  Prefer Edit/Write over shell rewrites; derive expectations in code.
- A MECHANISM THAT REWRITES FILES (image automation, a transformer, codegen)
  is proven OFFLINE first: hand-write the output it would produce, then lint or
  render it. M9 sent a misplaced `$imagepolicy` marker straight to a live
  cluster — it replaced a whole image ref with a bare tag, and a seconds-long
  `kubectl kustomize` would have shown it. Slow loops (a cluster, a 10m
  reconcile, a 5m build) are EARNED, never the first attempt.
- Unit fakes pin YOUR contract, not the library's — every third-party call
  gets one run against the real dependency (a faked seek() passed where the
  real takes a TopicPartition); a drill probes EVERY process left alive.
  GitOps: [cluster-loop](../../.agents/skills/cluster-loop/SKILL.md) is the
  manual + failure catalogue — read it before debugging the cluster.
- A new check counts only once SEEN red (M4/M5) — and a mutation is not one
  until READ BACK: three M9 drills "passed" on edits that never landed (BSD
  `sed 0,/re/`, `perl -0pi` sans /g, an exec wrapper rewriting the command).
  Print the mutated line, THEN run the check. Never loosen an assertion in the
  commit changing it. A fixture built FROM the implementations proves only what
  it SAMPLES — fuzz for divergence classes (M6: 8 green, 7/15 diverged).
- Layout truth lives in the real browser: docs/ui.md §Rendered-page invariants.
- A gate SUPPLIES its own dependencies. A pass borrowing ambient state proves
  nothing — `pnpm check` used a gitignored .env and a dev broker, and had never
  run clean (M10). Rehearse CI by REMOVING the state. CI is a wrapper: steps
  live in `scripts/ci-local.mjs`; `pnpm ci-parity` fails on CI-only logic.
- Commit before every risky step (conventional + co-author line); one BUILDLOG
  line per session. AT its cap: a new lesson graduates a stale one out.
