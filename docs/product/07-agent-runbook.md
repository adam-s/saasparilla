# 07 — Autonomous build runbook

Operating protocol for a coding agent building saasparilla in the
background. Goal: **never stop to ask the maintainer.** Every ambiguity has
a resolution path below.

## Read order

1. [../../AGENTS.md](../../AGENTS.md) — hard rules (100-line caps, LTS
   lookups, comment style, explainability).
2. This directory, 00 → 06 — the product.
3. [../IMPLEMENTATION.md](../IMPLEMENTATION.md) — stack, tasks, ACs.
4. [../ui.md](../ui.md) before any frontend work; the other study tracks
   before their phase only.

**One-shot discipline:** at the START of each milestone, re-read the spec
files that govern it (don't trust memory of a 3,000-line corpus across a
long session); at the END, run its gate before touching the next. If a
single gate stays red after **3 distinct fix attempts** with no new
information, log `## Blocked` with the failing output and move to the next
independent milestone — grinding is not progress.

External best practices — from any model generation — are welcome inputs;
this repo's own gates outrank any blog post.

## Decision protocol (replaces asking)

When a needed detail is not specified anywhere:

1. Resolve by precedence ([00-product.md](00-product.md) §Precedence).
2. Still open → choose the **smallest reasonable option** consistent with
   existing patterns in the repo, preferring: boring over clever ·
   the shadcn/Nest/TanStack default over custom · less code over more.
3. Append one line to [DECISIONS.md](DECISIONS.md):
   `- 2026-08-13 M3: /sessions default page size 50 — matches /query default; no spec entry.`
4. Continue. **Do not stop, do not leave TODO questions in code.**

If two spec files genuinely contradict (not just differ in altitude): follow
precedence, log it under `## Conflicts` in DECISIONS.md, and continue.

## Authorized without asking

- Git: commit at every milestone (conventional messages + the AGENTS.md
  co-author line). **Push and PR to the private origin are allowed**
  (maintainer, 2026-08-13 — the amendment that retired "never push, never
  add a remote"). `main` is branch-protected: PR required, `ci` required,
  no bypass for anyone, so a direct push is refused by the SERVER and not
  by good intentions. Work on a branch, open a PR, let CI decide.
  `pnpm privacy:history` before a branch's first push — a push uploads
  every reachable object, and deleting a file later does not unsend it.
- Installing npm deps after the AGENTS.md LTS check
  (`npm view <pkg> dist-tags`); Python deps via `uv` the same way (check
  PyPI latest stable).
- Running docker compose stacks on the specified ports (5433, 6380,
  Redpanda 19092, Prometheus 9090, Grafana 3009, Gitea 3030, registry
  5000, kind clusters), `abctl local install --low-resource-mode` (it is
  heavy — up to 30 min first run; start it early in M7, work on while it
  pulls), `dg dev`, and spawning `claude -p` (plan-billed; ≤10 calls,
  concurrency 1, `ELECTRON_RUN_AS_NODE` stripped from child env).
- Reading `~/.claude/projects/**` (that's the product).
- Installing build prerequisites when missing: `uv` (official installer),
  Playwright's Chromium (`pnpm exec playwright install chromium`), `kind`,
  `flux` CLI — log each install in BUILDLOG.md.
- `docker compose up -d --build` (the scrubber image builds from the repo).
- Refactoring earlier milestones' code when a later milestone demands it —
  green `pnpm check` before and after.
- **Destructive debugging — but ONLY inside the
  [../debugging.md](../debugging.md) worktree protocol**: spray
  instrumentation and speculative edits in `git worktree add
  ../saasparilla-debug`, read the trace timeline, then bring back only the
  minimal fix (+ optionally promote one ad-hoc trace point to permanent).
  The main tree never receives exploratory edits. Remove the worktree
  after; parallel/resumed helpers use rsync copies, never a shared
  worktree.

## Forbidden regardless

- Committing anything derived from real transcripts: no fixture captured
  from `~/.claude`, no real project names, no session titles in tests. The
  tripwire 06-verification.md asks for now exists: `scripts/privacy-grep.mjs`,
  inside `pnpm check`. It enumerates the real names from `~/.claude/projects`
  and `~/Projects` rather than from a hand list, and `--history` scans every
  blob in every commit — the pre-push check.
- **Running `install-hooks.ts --write` — ever.** The builder IS a Claude
  Code session governed by `~/.claude/settings.json`; installing an HTTP
  hook mid-build makes every subsequent build action fire it at an API
  that is often down, poisoning the build with timeouts. T2.5's AC runs
  against a **temp copy** of settings.json; live installation is a
  maintainer step (listed under Awaiting maintainer). `/hooks` behavior is
  verified with simulated hook-payload POSTs from fixtures.
- Force-push, `--mirror`, `--delete`, and history rewrites; deleting the
  repository; publishing packages; creating AWS resources. (One scrub with
  `git filter-branch` was authorized on 2026-08-13 to remove a real project
  name from an unpushed blob before the first push; the denial was restored
  in the next commit. That is the shape of an exception: named, dated,
  reverted.) Pushing itself is no longer forbidden — see Authorized.
- Calling paid APIs. The M8 live smoke uses the **claude-cli provider**
  (`claude -p` — plan-billed, no API key, no marginal cost), capped at ≤10
  live calls, only after the mocked suite is green. The `anthropic-api`
  provider is exercised ONLY with the mock unless `ANTHROPIC_API_KEY` is
  already present. Never write a key anywhere; never prompt for one.
- Weakening a budget, skipping a failing gate, or marking a milestone done
  with red checks. If a gate cannot pass after honest effort, log a
  `## Blocked` DECISIONS.md entry with the failing output and move to the
  next independent milestone.
- Editing files under `docs/product/` **except** DECISIONS.md. Spec bugs
  found while building → log under `## Spec issues`, build what the spec
  says unless it is self-contradictory (then precedence rules).
- Anything that violates AGENTS.md (100-line caps apply to AGENTS.md +
  `.agents/`; skills built in M5 must respect them).

## Harness (how the one-shot run is wired — from Anthropic's own harness guidance)

Sources: "Effective harnesses for long-running agents" (Nov 2025), "Harness
design for long-running application development" (Mar 2026), the
code-migration-kit repo, and the Claude Code docs. The load-bearing rules:

- **M0 writes three harness artifacts and ASSERTS they exist** (Anthropic
  shipped a run with its own guardrails silently absent — nothing caught
  it):
  1. **`gates.json`** — every milestone gate as machine-readable entries,
     ALL initialized `"failing"`. A gate flips to `"passing"` only when its
     verifier's output artifact exists on disk. *Done is a file, not a
     claim.* It is unacceptable to remove, weaken, or edit gates or tests
     to make this file greener — fix the code or log Blocked.
  2. **`.claude/settings.json`** — deny-by-config guardrails: deny the
     IRREVERSIBLE (force-push, `--mirror`, `--delete`, history rewrites,
     repo deletion, `git reset/checkout/clean` variants) and writes outside
     the repo; allow push, PR and the read-only evidence commands
     (amended 2026-08-13). Guardrails against accident, not a security
     boundary — and deliberately NOT the enforcement for "no direct push to
     `main`", because a prefix pattern cannot express a branch. That one is
     server-side branch protection, which holds whatever runs git.
  3. **`.claude/rules/build-protocol.md`** (≤100 lines — AGENTS.md cap
     applies) — the standing protocol distilled: current milestone
     pointer, gate ledger rule, decision protocol, scratch-file rule.
     Unscoped rules are **re-injected after every compaction**; the
     kickoff prompt is not. Anything that must survive a 3 a.m. compaction
     lives here, never only in the prompt.
- **One T-task at a time inside a milestone.** The documented #1 failure of
  long runs is attempting too much at once and dying mid-context.
  Implement → verify → commit → next task.
- **The builder is not the grader.** At each milestone end, spawn a
  fresh-context Opus 5 subagent to adversarially review the diff against
  the gate list (flag only findings affecting correctness or stated
  requirements) BEFORE flipping gates. Claude out-of-the-box "is a poor QA
  agent" about its own work — the separation is the fix.
- **Verifiers print evidence into the transcript** — a few summary lines
  (pass/fail + the numbers), details to a log file. Both the `/goal`
  evaluator and the reviewer can only judge what appears in conversation;
  a verifier that only writes files is invisible to every grader.
- **Session ritual** at every milestone start (after any resume or
  compaction): `pwd` → read `temp/SCRATCH.md` + `gates.json` →
  `git log --oneline -20` → bring the stack up (`init.sh`, written in M0)
  → one end-to-end smoke before new work.
- **Git is the only rollback.** Checkpointing misses Bash-modified files
  and pnpm hard-links entirely. Commit before every risky step, not only
  at milestone ends. BUILDLOG.md lines carry a cost column (tokens/$ per
  milestone).
- **No agent teams** (documented: ~7× tokens, needs monitoring, no
  worktree isolation). Subagents only, per the Scratch state § above.

**Launch recipe (for the maintainer starting the run):** interactive
session at repo root, auto mode, `/autocompact 500k` (1M window — compact
early, never mid-milestone at the wall), sandbox `allowedDomains`
pre-populated (registry.npmjs.org, pypi.org, files.pythonhosted.org,
github.com, ghcr.io, docker.io, docker.redpanda.com, get.airbyte.com), env
`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP=40`, then per milestone:
`/goal <milestone gate condition, verbatim from gates.json> — stop after
40 turns`. The `/goal` evaluator is a separate model judging the
transcript after every turn — the cheap always-on grader. Fully-unattended
alternative: the reference devcontainer + bypass permissions (never on the
host).

## Milestones (strict order; each ends: gates green → DECISIONS.md entry → commit)

| M | scope | gate |
| --- | --- | --- |
| M0 | T1.1–T1.6 scaffold + the three **harness artifacts** (`gates.json` all-failing, `.claude/settings.json` guardrails, `.claude/rules/build-protocol.md`) + `init.sh` + `temp/` gitignored. shadcn: `--base radix`, prefer the Rhea style/preset; **if the preset/style flow is unclear or a code is unobtainable non-interactively, plain `init -t vite --base radix` is correct** — log whichever ran | `pnpm check` green; both dev servers serve hello pages; **harness artifacts exist (asserted by a script, not eyeballed)** |
| M1 | T3.1–T3.8 algorithms + T2.2 parser/assembler in `packages/core` | core tests green, incl. oracle tests |
| M2 | T2.1 migration · T2.3 scanner/importer as BullMQ jobs · T2.4 `/events` (TRANSPORT=direct until M6) · T2.5 hooks · seed/fixtures ([02](02-data-plane.md)) | ingest acceptance block in [06](06-verification.md) passes on fixtures AND real data |
| M3 | full API ([03](03-api.md)) + cache + rate limit + swagger (LLM endpoints stubbed → `LLM_UNAVAILABLE`) | API acceptance block; e2e green |
| M4 | web app ([04](04-web-app.md)) complete (LLM panels behind the feature flag) | web acceptance + `ui-spec.mjs` green on fixtures |
| M5 | observability: metrics, obs stack, obs-admin ([05](05-obs-admin.md)), verifier scripts, budgets, skills | obs acceptance; `stress.mjs` green; budgets board all-green or logged |
| M6 | phase 7: Kafka becomes the default event path + **`services/scrubber` (Python)** | pipeline acceptance block in [06](06-verification.md), incl. the redaction test |
| M7 | phase 8 ELT: abctl + Postgres→Postgres sync + Dagster marts (`pipeline/`) — **no credentials needed**. **Fallback if abctl cannot come up on this machine** (it needs ~8 GB Docker RAM and a ~30-min first pull): build the Dagster marts reading the app schema directly, keep the Airbyte component code committed-but-inactive, log `## Blocked (partial)` | ELT acceptance block (mart tests run in either mode) |
| M8 | phase 12 LLM: provider abstraction (claude-cli default — plan-billed) + digest + `/ask` + the **MCP server** (T12.3); live smoke via claude-cli, in-build | LLM acceptance block incl. live smoke, MCP + ask-evals; features flag correct in all three provider states |
| M9 | phase 10 **local GitOps twin, executed for real**: kind + Gitea container bootstrap + registry:2 + the image-automation loop (T10.1–T10.3 — all Docker, zero credentials) | T10.1–T10.3 AC: tag push rolls the cluster, no kubectl |
| M10 | `docs/DESIGN.md` drafted per IMPLEMENTATION §8 + CI workflows ([../ci.md](../ci.md)) incl. ruff/pytest job, green on the thin-wrapper principle + cloud-leg prep (below) | CI runs green locally via the same pnpm scripts; prep artifacts committed |

**Do not reorder M0–M4.** M5 may interleave with M4 once `/metrics`
exists. M6 must precede M7 (the marts read scrubbed data).

## Credential-gated work (prepare, don't execute, never stall)

These need accounts/secrets only the maintainer can provide. Build
everything up to the boundary, commit it, list what's missing in
DECISIONS.md `## Awaiting maintainer`, and continue elsewhere:

Note how short this list is now — the Docker twins (Gitea, registry:2, the
GitHub-API stub, the claude-cli LLM provider) moved almost everything into
the buildable set:

- **Phase 8 GitHub source, live flavor**: the stub-backed run is in scope
  (build it); swapping the stub for api.github.com needs a real PAT.
- **Phase 10 T10.4, the EC2 leg**: write the bootstrap script + docs
  (t4g.small, k3s install, `flux bootstrap github` for `clusters/aws/`),
  do not run it. Needs: AWS account. (The repo remote exists as of
  2026-08-13: `adam-s/saasparilla`, private.)
- **Phase 11 AWS legs**: OIDC role docs + workflows with `if:` guards on
  secrets presence. Needs: AWS account.
- **Live hook installation**: after the maintainer reviews the finished
  build, THEY run `node tools/install-hooks.ts --write` in their own
  session — never the builder (see Forbidden).

## Scratch state & subagents

- **No memory systems** (AGENTS.md hard rule): never write the out-of-repo
  memory store. Session STATE is **`temp/SCRATCH.md`** — gitignored,
  visible in the IDE, hard-capped at **100 lines**: at the cap, something
  comes out before anything goes in. Research notes live in `docs/temp/`
  (gitignored, uncapped) under PROMOTE-OR-PERISH: what a later milestone
  needs moves to docs/ before the task ends. Either way, anything worth
  keeping graduates to DECISIONS.md,
  BUILDLOG.md, or the code. Durable truths live only in
  version-controlled files.
- **Every subagent spawns as Opus 5** (`model: opus`), one narrow question
  or task each; a subagent's silence is ambiguous — have it report what it
  looked at, not only what it found.

## Cadence & reporting

- Work in small commits inside a milestone; milestone commit message lists
  the gates that passed.
- Keep a running `docs/product/BUILDLOG.md` (append-only, one line per work
  session: date, milestone, what changed, gate status). This plus
  DECISIONS.md is the maintainer's async status view — write for a reader
  who was not watching.
- On unrecoverable environment failure (docker daemon gone, disk full):
  write the state to BUILDLOG.md and stop cleanly — the only sanctioned
  stop.

## Definition of total done

M0–M10 committed, [06-verification.md](06-verification.md) demo script
passes start-to-finish on this machine, the local GitOps twin rolls on a
tag push, a real plan-billed digest exists, DECISIONS.md has no unresolved
`## Blocked` entries, and BUILDLOG.md's final entry says which budgets are
green and which cloud legs await the maintainer.
