# Debugging — the trace spine + the worktree protocol

**Status: design only — nothing below is built yet.** The three
implementations this file names (`packages/core/src/debug.ts`,
`services/scrubber/src/debug.py`, `apps/web/src/debug.ts`) do not exist.
This has now slipped twice: projected for M5 (closed without it — the
runbook's M5 row never included it), retargeted to M6, and M6 also closed
without it (DECISIONS 2026-08-13 ×2). Current target: **M7**, where the
Dagster pipeline will want the trace spine anyway. Until built, treat
every path and env var here as a spec, not a fact.

Ported from goldseam's proven pattern
(`~/Projects/goldseam/.agents/reference/debug-tracing.md`): built-in,
off-by-default file tracing so a bug is a `grep`, not a guess — plus a
git-worktree protocol so an agent can be **destructive while debugging**
(spray logs, mutate code, bisect) without ever dirtying the main tree.

## The trace spine — one format, three languages

Implementations: `packages/core/src/debug.ts` (API + anything Node),
`services/scrubber/src/debug.py` (Python), `apps/web/src/debug.ts`
(browser — see delivery below). **Identical env contract and line format
everywhere**, so one `sort` of one file yields a true cross-service
timeline:

```text
<ISO-8601-ms> <corr> r<ring> <lang:location> <message> <json?>
2026-08-13T14:02:11.482Z evt:a1b2 r0 py:scrubber.consume redacted {"type":"aws-key"}
2026-08-13T14:02:11.490Z evt:a1b2 r0 ts:events.upsert deduped {"existing":true}
```

- **`corr`** groups one logical operation across services: `evt:<insertId>`
  for pipeline events, `req:<requestId>` for API requests, `ses:<uuid>`
  for ingest, `job:<bullmq id>` for jobs. Producers pass it along (Kafka
  header `x-corr`, HTTP header `x-corr`).
- **Rings, concentric**: r0 = decision points (state transitions, verdicts,
  sizes); r1 = the wider field (full candidate lists, query SQL + params);
  r2 = payload-heavy (full reduced event, full LLM prompt text — the
  redaction-leak hunt lives here). Start narrow; widen only when r0 didn't
  reveal it.

## The invariants (pinned by tests in all three implementations)

1. **OFF by default, free when off** — `SAAS_TRACE` unset ⇒ every `trace()`
   call is one env/flag check and a return. Behavior is byte-identical
   with tracing on or off (the transparency invariant).
2. **Never throws, never blocks** — a broken payload builder or full disk
   loses trace lines, never correctness.
3. **File only, artifacts never** — writes to `SAAS_TRACE_FILE` (default
   `/tmp/saasparilla-debug/trace.log`, append). Payloads built lazily via
   thunk: `trace('events.upsert', 'deduped', () => ({existing}), 0)`.
4. **Secrets discipline**: r0/r1 lines must be safe to share; anything
   that could carry user content is r2 only.

Env: `SAAS_TRACE=1` · `SAAS_TRACE_FILE=…` · `SAAS_TRACE_RING=0|1|2`
(default 0) · `SAAS_TRACE_STDERR=1` (mirror; default off).

**Browser delivery**: the web apps can't append to files — their `trace()`
buffers lines and POSTs batches to `POST /debug/trace` (API appends them
verbatim to the same file). That endpoint exists ONLY when the API itself
runs with `SAAS_TRACE=1` (404 otherwise) and is absent from the OpenAPI
spec — a debug surface, not an API.

## The worktree protocol — destructive debugging, clean main tree

When a bug resists the permanent r0 points, the agent (or you) goes
destructive — in isolation:

```bash
git worktree add ../saasparilla-debug HEAD   # main tree untouched from here
cd ../saasparilla-debug
# spray ad-hoc trace() calls, add prints, comment things out, bisect —
# anything goes; the spine ships in prod code so injection needs no wiring
SAAS_TRACE=1 SAAS_TRACE_RING=1 pnpm test:integration   # or reproduce however
sort /tmp/saasparilla-debug/trace.log | less           # read the timeline
```

Rules, learned the hard way in goldseam:

- **Findings travel back as a report, never as a diff.** Read the
  timeline, name the cause, then apply ONLY the minimal fix to the main
  tree (plus, if the hunt required an ad-hoc trace point that would help
  next time, promote exactly that call to a permanent r0/r1 point — that
  is how the spine grows).
- **Remove the worktree when done** (`git worktree remove --force
  ../saasparilla-debug`). A lingering debug worktree becomes a second
  source of truth.
- **Parallel or resumable agents use rsync copies, not a shared worktree**
  (`rsync -a --exclude node_modules --exclude .git . <tmpdir>/`) —
  goldseam's mutation harness corrupted itself when resumed agents shared
  one worktree.
- The scrubber joins the same protocol: `uv run` inside the worktree copy
  works because the venv is per-directory.

## Analyze — what the timeline answers

- **Pipeline bugs**: follow one `evt:` corr across intake (ts) → relay
  (ts) → scrub (py) → upsert (ts). A missing hop IS the bug's address.
- **Redaction leaks**: `SAAS_TRACE_RING=2`, grep `prompt:full` /
  `event:reduced` lines for anything that should have been stripped —
  the same leak-hunt goldseam runs on its prompts.
- **Perf mysteries**: timestamps are ms — `awk` the deltas between a
  corr's first and last line before reaching for the profiler.
- **Cross-language disagreement** (the TS-vs-Python reduction fixture
  failing): trace both implementations on the same fixture, diff the two
  r1 timelines line-by-line.

## Cluster symptoms that name their own cause (M9)

The full catalogue and the commands live in
[.agents/skills/cluster-loop](../.agents/skills/cluster-loop/SKILL.md); these
are the ones whose message points somewhere other than the fault.

| Message | Actual cause |
| --- | --- |
| `basic auth cannot be sent over HTTP` | the git server is plain HTTP; Flux has no override — it must be HTTPS |
| `authentication required: Failed to authenticate user` | a token rotation revoked the credential Flux already holds |
| `No addresses have been assigned to the Gateway` | kind has no load balancer; the data plane needs NodePort |
| `invalid literal for int(): 'tcp://10.96…'` | a Service name injected `<NAME>_PORT` over the app's own config key |
| `field is immutable` after a release | automation rewrote a Job's image; migrations belong in an initContainer |
| `ErrImagePull` on a tag-shaped name | an `$imagepolicy` `:tag` marker sat on an `image:` line and ate the whole ref |
| a Kustomization ignoring `flux reconcile` | it is mid-reconcile under `wait: true`; `flux suspend` + `resume` |
| status says `True` but nothing works | Gateway API status is stale — the controller stopped managing the object |

## Builder integration

The one-shot builder ([product/07-agent-runbook.md](product/07-agent-runbook.md))
builds `debug.ts`/`debug.py` in M1–M2 alongside the code they observe
(the invariant tests are part of `pnpm check`), and MUST use the worktree
protocol for any debugging that involves adding instrumentation or
speculative edits — the main tree only ever receives minimal, reasoned
fixes. BUILDLOG.md notes each worktree hunt: corr id, finding, fix.
