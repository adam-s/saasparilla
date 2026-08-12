# 01 — Domain model

Entities, the complete metric catalog, session-shape classification, and the
display-format rules. Storage DDL lives in
[../IMPLEMENTATION.md](../IMPLEMENTATION.md) §4.1; this file defines what the
data *means* and how it must behave and appear.

## Entities

```text
Project 1──* Session 1──* Turn
                  │
                  └────* ToolCall        (belongs to a turn via turn_idx)
Event                                     (append-only; hooks + generic events)
```

- **Project** — `id` (munged dir, `-Users-adamsohn-Projects-saasparilla`),
  `path` (dotted: `Users.adamsohn.Projects.saasparilla`), `name` (leaf:
  `saasparilla`). Created on first ingest of any session in that directory.
- **Session** — identity is the transcript UUID. Fields the product uses:
  title (from `ai-title`, nullable → display fallback "Untitled session"),
  model (last assistant model seen), git_branch, cc_version, started_at,
  ended_at, turn_count, four token counters, est_cost_usd (nullable when
  model unknown), shape.
- **Turn** — idx (0-based), started_at, ended_at, prompt_chars (length of
  the user's text, text itself NOT stored), input/output tokens attributed
  to this turn.
- **ToolCall** — id (the `tool_use` block id), name, started_at,
  duration_ms (nullable when the session was interrupted before the result),
  is_error.
- **Event** — insert_id (unique), type, payload jsonb, occurred_at,
  received_at, redactions int (count of scrubber redactions applied).
  Types in v1: `hook.postToolUse`, `hook.stop`, `hook.sessionStart`,
  `hook.userPromptSubmit`, `toolUsed`, `otel.metric`, `custom` (anything
  else accepted verbatim).
- **Digest** — id, week_start (date, Monday, unique), body_md (the LLM
  prose, ≤600 tokens), model, generated_at, input_summary jsonb (the exact
  aggregate payload sent to the LLM — kept for audit: what left the
  machine is inspectable). Written by the weekly digest job; read-only
  otherwise.
- **LlmCall** — the audit trail for every model call (the MLflow-tracing
  idea, one table instead of a platform): id, feature (digest|ask),
  model, prompt_version, input_tokens, output_tokens, latency_ms,
  est_cost_usd, is_error, created_at. Never bodies. Powers the `llm_*`
  metrics and the "what has AI cost this product" answer about itself.

**Attribution rules (load-bearing):**
- Sidechain (subagent) records: token usage and tool calls are added to the
  **session** totals but create **no turns**; `sessions.turn_count` counts
  main-chain turns only. A session-level `sidechain_tool_calls` count is
  kept so the Session page can say "‥plus N subagent tool calls".
- A tool call belongs to the turn that was open when its `tool_use` block
  was emitted.
- A session's project is fixed by the transcript's directory, even if `cwd`
  changed mid-session.

## Time semantics

- Storage: UTC (`timestamptz`) everywhere. Never store local times.
- Bucketing (`timeDimension` in the query API): buckets are computed in the
  **server's IANA timezone** (env `TZ`, else system default). A `day` is a
  local calendar day; a `week` starts **Monday**; a `month` is a calendar
  month. The active zone is echoed in every query response's `annotations`.
- Display: the web apps render instants in the browser's local zone; date
  bucket labels come from the API as `YYYY-MM-DD` strings and are shown
  verbatim.
- "Previous period" for deltas: the equal-length window immediately before
  the selected range (range 2026-07-14→2026-08-12 compares against
  2026-06-15→2026-07-13).

## Metric catalog

This is the complete list. Every metric: stable snake/dot id, display name,
unit, plain-language definition (shown as the info-tooltip in the UI,
verbatim), and computation. `groupBys` = the dimensions it may be grouped
by. All metrics respect the active time range and project filter.

| id | name | unit | groupBys |
| --- | --- | --- | --- |
| `sessions.count` | Sessions | count | project, model, shape |
| `tokens.total` | Total tokens | tokens | project, model |
| `tokens.output` | Output tokens | tokens | project, model |
| `tokens.cache_read` | Cache-read tokens | tokens | project, model |
| `cost.estimated` | Est. cost | usd | project, model |
| `session.duration.p50` | Median session length | seconds | project |
| `session.duration.p90` | P90 session length | seconds | project |
| `turns.per_session.p50` | Median turns/session | count | project |
| `tools.calls` | Tool calls | count | project, tool |
| `tools.error_rate` | Tool error rate | ratio | project, tool |
| `focus.time` | Focus time | seconds | project |
| `cache.hit_ratio` | Cache hit ratio | ratio | project, model |

Definitions (tooltip text, verbatim):

- **Sessions** — "Claude Code conversations started in this period."
- **Total tokens** — "Input + output tokens across all requests, including
  subagents. Cache reads and writes are counted separately."
- **Output tokens** — "Tokens Claude generated."
- **Cache-read tokens** — "Input served from prompt cache instead of being
  reprocessed — the cheap kind."
- **Est. cost** — "Estimated from public per-token prices for each model.
  Estimate only — your plan may bill differently."
- **Median / P90 session length** — "Wall-clock time from a session's first
  record to its last."
- **Median turns/session** — "A turn is one prompt from you and everything
  Claude did before your next prompt."
- **Tool calls** — "Individual tool invocations: file reads, edits, shell
  commands, searches, subagent launches."
- **Tool error rate** — "Share of tool calls that returned an error."
- **Focus time** — "Time Claude was actively working for you: overlapping
  tool activity merged, so parallel work isn't double-counted. Each call
  counts for at least 30 seconds."
- **Cache hit ratio** — "cache-read ÷ (cache-read + fresh input). Higher is
  cheaper and faster."

Computation notes:

- Percentile metrics use the core `quickselect` over raw per-session values
  fetched for the range — computed in `packages/core`, not SQL.
- `focus.time`: for each tool call build the interval
  `[started_at, started_at + max(duration_ms, 30_000)]`; merge intervals
  per project-day (core `intervals`); sum coverage; then aggregate to the
  requested granularity. Calls with null duration count as the 30s floor.
- `tools.error_rate` = errors/calls; when calls = 0 the metric is `null`
  (rendered "–"), never 0.
- `cache.hit_ratio` = cache_read / (cache_read + input); null when the
  denominator is 0.
- `cost.estimated`: Σ over sessions of per-model rates × token counts.
  Rates live in `packages/core/src/pricing.ts` keyed by model-id prefix
  with fields `inputPerMTok`, `outputPerMTok`, `cacheReadPerMTok`,
  `cacheWritePerMTok`. Seed values (VERIFY against docs.claude.com pricing
  at build time; if verification impossible, keep these and log a
  DECISIONS.md entry): opus 15/75, sonnet 3/15, haiku 1/5; cacheRead =
  0.1×input, cacheWrite = 1.25×input; fable → opus rates. Unknown model →
  est_cost_usd null, rendered "–", never 0.

## Session shapes

Classified at ingest by `packages/core/src/shape.ts` from cheap structural
features. **Checked in this exact order; first match wins.** The classifier
returns `{ shape, evidence }` where evidence is the list of feature values
that fired — the Session page displays it verbatim.

| # | shape | rule |
| --- | --- | --- |
| 1 | `delegation` | any tool call named `Agent`, `Task`, or `Workflow` |
| 2 | `one-shot` | exactly 1 turn AND ≥1 tool call AND zero tool errors |
| 3 | `thrash` | ≥3 Edit/Write calls to the same file within one turn, OR tool error rate ≥ 25% (min 4 calls) |
| 4 | `correction-loop` | ≥3 turns AND ≥50% of follow-up prompts arrived < 2 min after the previous assistant stop |
| 5 | `explore-heavy` | ≥60% of tool calls are Read/Grep/Glob/WebFetch/WebSearch/ToolSearch (min 5 calls) |
| 6 | `hand-holding` | ≥6 turns AND < 2 tool calls per turn |
| 7 | `other` | none of the above |

Display: colored `Badge` — delegation `chart-4`, one-shot `chart-2`,
thrash `destructive`, correction-loop `chart-5`, explore-heavy `chart-3`,
hand-holding `chart-1`, other `muted`. Tooltip = shape name + one-line
definition; click opens the evidence popover.

Thrash detection note: "same file" uses `tool_input.file_path` when present
in the transcript's tool_use block; if absent, that clause cannot fire (no
path guessing).

## Tool categories (one palette, used everywhere)

| category | tools | color token |
| --- | --- | --- |
| read | Read, Grep, Glob, WebFetch, WebSearch, ToolSearch | `chart-2` |
| write | Edit, Write, NotebookEdit | `chart-1` |
| execute | Bash | `chart-3` |
| delegate | Agent, Task, Workflow, Skill | `chart-4` |
| other | anything else (incl. MCP tools) | `chart-5` |

## Display formats (used identically in both web apps)

- **Tokens:** compact — `843`, `12.4K`, `1.2M`, `3.4B`. One decimal, no
  trailing `.0`.
- **Cost:** `~$4.83` (tilde signals estimate; two decimals; `~$0.00` allowed;
  null → `–`).
- **Durations:** `<60s` → `42s`; `<60m` → `12m`; `<24h` → `1h 24m`; else
  `2d 3h`. No seconds once minutes are shown.
- **Ratios:** percentage, one decimal — `3.1%`. Null → `–`.
- **Deltas:** `▲ 12.4%` / `▼ 8.1%` vs previous period; ▲ colored per
  polarity — for cost and error-rate an increase is bad (`destructive`),
  for everything else neutral foreground. Previous period empty → `–` with
  tooltip "No data in previous period".
- **Timestamps:** `Aug 12, 14:32` (browser zone); table tooltips show ISO.
- **Empty numeric cells:** `–` (en dash), never `0`, never blank, unless
  the true measured value is zero.
