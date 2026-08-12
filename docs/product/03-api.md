# 03 — API specification

Every endpoint the NestJS app (`apps/api`, port 3001) serves. JSON only.
No auth (see [00-product.md](00-product.md) non-goals). All times ISO-8601
UTC with `Z`. Unknown request fields are rejected (`400 UNKNOWN_FIELD`) —
strict validation everywhere.

## Error envelope (every non-2xx)

```jsonc
{ "error": { "code": "INVALID_METRIC", "message": "Unknown metric id 'tokens.totl'. Valid ids: …", "details": { "field": "metrics[0]" } } }
```

Codes: `VALIDATION` (malformed body/params), `UNKNOWN_FIELD`,
`INVALID_METRIC`, `INVALID_FILTER`, `INVALID_CURSOR`, `NOT_FOUND`,
`PAYLOAD_TOO_LARGE`, `RATE_LIMITED`, `UNSUPPORTED_MEDIA`,
`LLM_UNAVAILABLE` (LLM endpoints when no provider resolved —
`LLM_PROVIDER=none` — or the provider call failed; message says which),
`INTERNAL`.
`message` is always human-actionable (say what was wrong AND what is
valid). `INTERNAL` never leaks stack traces.

## Endpoint index

| method + path | purpose | rate-limited | cached |
| --- | --- | --- | --- |
| GET `/healthz` | liveness/readiness (terminus: pg + redis) | no | no |
| GET `/metrics` | Prometheus exposition | no | no |
| POST `/query` | metric queries | yes | yes |
| GET `/metadata/metrics` | metric catalog | yes | static |
| GET `/metadata/projects` | project tree + rollup counts | yes | yes |
| GET `/sessions` | session list (cursor) | yes | yes |
| GET `/sessions/:id` | session detail | yes | yes |
| POST `/events` | generic event intake (→ Kafka pipeline) | yes | no |
| POST `/hooks` | Claude Code hook intake (→ Kafka pipeline) | no | no |
| GET `/metadata/features` | feature flags (`{"llm": bool}`) | yes | no |
| GET `/digest/latest` | most recent weekly digest | yes | yes |
| POST `/ask` | natural-language question → answer + query | yes (10/min) | no |
| GET `/perf/budgets` | serves `perf/budgets.json` | no | no |
| POST `/otel/v1/metrics`, `/otel/v1/logs` | OTLP intake | no | no |
| `/mcp` (streamable HTTP + stdio) | MCP plane: 4 read tools + 1 write verb | yes | per-tool |

Rate limit: 100 requests/min per client IP over the sliding-window counter;
exceeded → `429 RATE_LIMITED` with `Retry-After` seconds.

Caching: key = `q:{watermarkVersion}:{sha256(canonical request)}`;
in-process LRU (500 entries, 60 s TTL) in front of Redis (`SETEX 300`).
A request field `"fresh": true` (POST) or query param `?fresh=1` (GET)
bypasses read-through but still populates the cache.

## POST /query

Request:

```jsonc
{
  "metrics": ["tokens.total", "sessions.count"],       // 1–6 ids, from the catalog
  "groupBy": "project",                                 // project|model|tool|shape|null
  "filters": [                                          // 0–8, ANDed
    { "field": "project.path", "op": "DESCENDANT_OF", "value": "Users.adamsohn.Projects" },
    { "field": "session.shape", "op": "IN", "value": ["thrash"] },
    { "field": "session.model", "op": "EQ", "value": "claude-opus-5" }
  ],
  "timeDimension": { "granularity": "week",             // day|week|month|null (null = one total row)
                     "start": "2026-05-01", "end": "2026-08-12" },   // inclusive dates, required
  "limit": 50,                                          // 1–500, default 50
  "cursor": null,                                       // from previous nextCursor
  "fresh": false
}
```

Filter fields: `project.id`, `project.path` (only field allowing
`DESCENDANT_OF`), `session.model`, `session.shape`, `session.git_branch`,
`tool.name` (valid only when the metric reads tool_calls). Ops: `EQ`, `IN`,
`GTE`, `LTE` (the comparators only on ISO dates against `session.started_at`
via field `session.started_at`). Violations → `400 INVALID_FILTER` naming
the field/op pair.

Response:

```jsonc
{
  "rows": [ { "group": "saasparilla", "ts": "2026-08-04",
              "tokens.total": 1234567, "sessions.count": 7 } ],
  "annotations": {
    "tokens.total": { "unit": "tokens", "name": "Total tokens" },
    "sessions.count": { "unit": "count", "name": "Sessions" },
    "timezone": "America/New_York",
    "watermarkVersion": 41
  },
  "nextCursor": "eyJnIjoi…"    // null when exhausted
}
```

Rules: rows ordered `(group asc, ts asc)`; keyset cursor over that order;
`group` omitted when `groupBy: null`; `ts` omitted when `timeDimension`
granularity is null; a metric with no data in a bucket → `null`, and
group×bucket combinations with no rows at all are omitted (the client
zero-fills for charts). A group value of `null` (e.g. unknown model)
serializes as the string `"(unknown)"`.

## GET /metadata/metrics

Returns the [01-domain.md](01-domain.md) catalog verbatim so the frontends
hardcode nothing:

```jsonc
{ "metrics": [ { "id": "tokens.total", "name": "Total tokens", "unit": "tokens",
                 "description": "Input + output tokens across all requests…",
                 "groupBys": ["project", "model"] }, … ] }
```

## GET /metadata/projects

`?mode=hierarchical|leaf-only` (default hierarchical), `?start=&end=`
(default last 30 days). Returns the project tree with per-node
`sessions.count` rolled up in the requested mode:

```jsonc
{ "tree": [ { "id": "-Users-adamsohn-Projects", "name": "Projects",
              "path": "Users.adamsohn.Projects", "sessions": 132,
              "children": [ { "id": "-Users-adamsohn-Projects-saasparilla",
                              "name": "saasparilla", "path": "…", "sessions": 41,
                              "children": [] } ] } ],
  "mode": "hierarchical" }
```

## GET /sessions

Query params: `cursor`, `limit` (default 50, max 200), `sort`
(`started_at|duration|tokens|cost`, prefix `-` for desc; default
`-started_at`), `projectPath` (DESCENDANT_OF semantics), `shape`, `model`,
`start`, `end`, `q` (case-insensitive substring on title), `fresh`.

Row shape:

```jsonc
{ "sessions": [ { "id": "860ddb5c-…", "title": "Span interview prep plan",
    "project": { "id": "-Users-…", "name": "saasparilla" },
    "startedAt": "2026-08-12T16:44:39Z", "endedAt": "2026-08-12T19:02:11Z",
    "durationSec": 8252, "turnCount": 9, "model": "claude-fable-5",
    "gitBranch": "main", "tokens": { "input": 91000, "output": 48000,
    "cacheRead": 1730000, "cacheCreation": 210000 },
    "estCostUsd": 12.41, "shape": "delegation",
    "active": false } ],
  "nextCursor": null }
```

`active` = `endedAt > now − 5 min`.

## GET /sessions/:id

Everything the Session page needs in one call. `404 NOT_FOUND` for unknown
ids (message includes the id).

```jsonc
{ "session": { …same fields as the list row…,
    "ccVersion": "2.x", "sidechainToolCalls": 12,
    "shapeEvidence": [ "delegation: 3 calls to Agent" ] },
  "turns": [ { "idx": 0, "startedAt": "…", "endedAt": "…",
               "promptChars": 2411, "tokens": { "input": …, "output": … },
               "toolCalls": [ { "id": "toolu_01…", "name": "Bash",
                                "category": "execute", "startedAt": "…",
                                "durationMs": 1240, "isError": false } ] } ] }
```

Turns ordered by idx; toolCalls by startedAt. No prompt text anywhere
(privacy rule). `category` computed server-side from the
[01-domain.md](01-domain.md) table.

## POST /events

```jsonc
// request                                   // responses
{ "insertId": "abc-123",                     // 202 { "deduped": false }
  "type": "toolUsed",                        // 202 { "deduped": true }
  "occurredAt": "2026-08-12T17:00:00Z",      // 400 VALIDATION (missing/bad fields)
  "payload": { "toolId": "vs-code" } }       // 413 PAYLOAD_TOO_LARGE (>64KB)
```

## POST /hooks

Accepts any Claude Code hook JSON body; behavior per
[02-data-plane.md](02-data-plane.md). Responds `200 {}` in all cases where
the body parses as JSON; unparseable → `400`. Never 5xx for weird-but-JSON
payloads — count them (`hooks_unrecognized_total`) and return `200 {}`.

## GET /metadata/features

`{ "llm": true, "llmProvider": "claude-cli" }` — `llm` is true iff an LLM
provider resolved (`claude-cli` when the `claude` binary is on PATH — the
plan-billed default; `anthropic-api` when a key is set; `none` otherwise).
The web app renders the digest and Ask panels only when true; everything
else is identical either way.

## GET /digest/latest

`200 { "digest": { "weekStart": "2026-08-04", "bodyMd": "…", "model":
"claude-sonnet-5", "generatedAt": "…" } }` — or `200 { "digest": null }`
when none exists yet (the panel renders its empty state; never a 404).
With `llm: false` this endpoint still serves any digest rows that already
exist — history stays readable; only *generation* needs the key.

## POST /ask

Request: `{ "question": "which project cost the most last month?" }`
(1–500 chars). Behavior: one Claude call carrying the metric catalog + the
query JSON schema, instructed to emit ONLY a `/query` DSL body (forced
tool-use on the api provider; strict-JSON prompting + fence-strip parsing
on the claude-cli provider, one re-prompt allowed on parse failure) → the
server validates it like any client request → executes locally → a second
model call summarizes rows into one sentence. Hard caps: 2 model calls
(3 with the one re-prompt), `max_tokens` 400 each, 10 req/min per IP (own
sliding window).

```jsonc
// 200
{ "answer": "goldseam: ~$41.20 of an estimated $63.05 total in July.",
  "query": { …the executed /query body… },      // always shown to the user
  "rows": [ … ] }                                // the rows that back the answer
// 503 LLM_UNAVAILABLE when llm:false; 422 VALIDATION when the model's
// query fails validation (message: "couldn't translate that question —
// try naming a metric, project, or time range").
```

## MCP plane — `/mcp`

An MCP server over the same domain (`@modelcontextprotocol/sdk`; stdio for
local clients, streamable HTTP at `/mcp`). Tools, each with a JSON-schema
input mirroring the REST contract:

- `query_metrics` — the `/query` request body verbatim; returns rows +
  annotations. Identical results to REST for identical input (tested).
- `list_sessions` — the `/sessions` params; returns the list rows.
- `get_session` — `{ id }`; returns the `/sessions/:id` shape.
- `get_digest` — no input; returns the latest digest (or null).
- `regenerate_digest` — **the one write verb, absent from REST** (it
  enqueues the BullMQ digest job; requires `llm: true`, else the tool
  reports an error). The REST/MCP asymmetry is deliberate — it mirrors
  Span's own MCP plane, whose write verbs have no REST equivalent, and it
  makes "why would MCP and REST differ?" a question we've already answered.

Tool descriptions are written for LLM consumption (front-loaded purpose,
explicit units). No API key involved — these tools are called *by* an LLM
client (e.g. Claude Code), not callers of one. Registering the server in
Claude Code closes the loop: the tool being measured can query its own
usage.

## GET /perf/budgets

Serves the parsed contents of `perf/budgets.json` plus
`{"loadedAt": "<iso>"}`. `500 INTERNAL` if the file is missing/invalid
(that is a build error worth surfacing loudly).

## GET /healthz

`{ "status": "ok", "info": { "postgres": { "status": "up" }, "redis": { "status": "up" } } }`
— 200 when both up, 503 otherwise (terminus default shape). Redis being
down degrades caching but NOT query correctness; still report it here.

## OpenAPI

`@nestjs/swagger` decorates everything above; spec served at `/api-docs`
(UI) and `/api-docs-json`. The e2e suite asserts the JSON contains every
path in the endpoint index — drift between spec and code fails CI.
