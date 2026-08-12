# Build log

Append-only; one line per work session: date, milestone, what changed, gate
status, cost when known.

- 2026-08-12 M0: git init on main; harness artifacts (gates.json all-failing, .claude/settings.json guardrails, .claude/rules/build-protocol.md, init.sh, temp/ gitignored, assert script); T1.1–T1.6 scaffold (workspace, docker on 5434/6381, core, Nest api hello, shadcn radix-rhea web with dashboard-01 + lint tripwire + MCP/skill tooling, CI stub). `pnpm check` green; both dev servers smoke-tested. Gate: pending review.
- 2026-08-12 M0 review: fresh-context Opus reviewer found 2 blockers (stale lockfile vs frozen-lockfile CI; cursor.ts using DOM globals absent from core's lib) + 5 minors (nested web lockfiles, API tests outside typecheck, web build outside check, ineffective ../** deny patterns, weak assert). All fixed: lockfile regenerated, cursor.ts got hand-written UTF-8/base64url codecs, web build added to check, tsconfig.build.json split for api. Gate M0 flipped with regenerated evidence.
- 2026-08-12 M1: all 8 algorithm modules (heap/topK, intervals, quickselect+percentile, path-tree rollup, sliding-window, LRU+TTL, cursor codec, shape classifier) + pricing table (rates verified against published pricing — opus now 5/25, spec seed was legacy 15/75) + transcript records/parse/assemble with per-requestId usage-delta dedupe. 82 core tests incl. sort-based oracles, all green. Tests caught 1 real bug (sliding-window under- vs over-count bound). Gate: pending review.
