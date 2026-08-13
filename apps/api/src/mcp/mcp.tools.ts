// The MCP tool plane (IMPLEMENTATION §T12.3 · 03-api.md §MCP plane).
//
// Every tool is a thin adapter over the REST controller that already answers
// the same question — not a reimplementation. `query_metrics` calls
// QueryController.query, so "identical results to REST for identical input" is
// true by construction rather than by test; the test then proves it rather than
// being the only thing holding it up. Validation, the watermark, the cache key
// and the executor all come along for free, because they live inside the method
// being called.
//
// Descriptions are written for an LLM to read, not a human to skim:
// front-loaded purpose, explicit units, and the things a caller cannot discover
// from the schema alone (MCP clients cannot call `GET /metadata/metrics`).
import type { Queue } from "bullmq";
import { ApiError } from "../common/errors.ts";
import type { LlmController } from "../llm/llm.controller.ts";
import type { LlmService } from "../llm/llm.service.ts";
import type { QueryController } from "../query/query.controller.ts";
import { filterFieldOps, metricCatalogLines, queryBodyJsonSchema } from "../query/query.schema.ts";
import {
  MAX_LIMIT as SESSIONS_MAX_LIMIT,
  SORTS,
  type SessionsController,
} from "../sessions/sessions.controller.ts";

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint?: boolean };
  call(input: Record<string, unknown>): Promise<unknown>;
}

export interface McpDeps {
  queries: QueryController;
  sessions: SessionsController;
  llmController: LlmController;
  llm: LlmService;
  digestQueue: Queue;
  /** The bucketing timezone of THIS process. Named in the descriptions rather
   *  than left as "the server's timezone", because it is the one thing an MCP
   *  client cannot see and it silently changes the answer: a stdio server
   *  started in a local shell and an API started with TZ=UTC give different
   *  totals for the same July, both correct, at the same watermark. Measured on
   *  the live smoke — 1664 sessions vs 1662 — and it read like a data bug until
   *  the annotations were compared. */
  timezone: string;
}

const EMPTY_INPUT = { type: "object", properties: {}, required: [] as string[] };

/** `/sessions` takes query-string params, so every value arrives as a string.
 *  Stringifying here rather than re-implementing the parse is deliberate: the
 *  controller's own `parseList` then applies — same limits, same error
 *  messages, same rejection of unknown params. */
function asQueryParams(input: Record<string, unknown>): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(input))
    if (value !== undefined && value !== null) params[key] = String(value);
  return params;
}

export function buildTools(deps: McpDeps): McpTool[] {
  return [
    {
      name: "query_metrics",
      description:
        "Run a metric query over this developer's Claude Code usage: metrics × groupBy × " +
        "filters × time buckets, returning rows plus an annotations block naming each " +
        `metric's unit and the bucketing timezone. Available metrics and their units — ${metricCatalogLines()}. ` +
        `Filter operators are per-field — ${filterFieldOps()}. Dates are inclusive calendar ` +
        `days (YYYY-MM-DD) bucketed in ${deps.timezone}, which every response repeats in ` +
        "its annotations. This is the same query plane the dashboard reads, so results match " +
        "what the web app shows when both run in that timezone.",
      inputSchema: queryBodyJsonSchema(),
      annotations: { title: "Query usage metrics", readOnlyHint: true },
      call: (input) => deps.queries.query(input),
    },
    {
      name: "list_sessions",
      description:
        "List Claude Code sessions newest-first, one row per session with its project, " +
        "model, shape, duration in seconds, token counts, and estimated cost in USD. " +
        "Keyset-paginated: pass the returned nextCursor to get the following page. " +
        "Use this to find sessions; use get_session for what happened inside one.",
      inputSchema: {
        type: "object",
        properties: {
          limit: {
            type: "integer",
            minimum: 1,
            maximum: SESSIONS_MAX_LIMIT,
            description: "Rows per page, default 50.",
          },
          cursor: { type: "string", description: "nextCursor from the previous page." },
          sort: {
            type: "string",
            enum: [...SORTS, ...SORTS.map((field) => `-${field}`)],
            description: "Sort field; a '-' prefix sorts descending. Default -started_at.",
          },
          projectPath: {
            type: "string",
            description: "Dotted project path; matches that project and its descendants.",
          },
          shape: { type: "string", description: "Session shape id, e.g. explore-heavy." },
          model: { type: "string", description: "Exact model id, e.g. claude-opus-5." },
          start: { type: "string", description: "Inclusive YYYY-MM-DD lower bound." },
          end: { type: "string", description: "Inclusive YYYY-MM-DD upper bound." },
          q: { type: "string", description: "Case-insensitive substring of the session title." },
        },
        // Enumerated from the controller's own allow-list, minus `fresh` (a
        // cache-bypass switch is an operator concern, not a question an
        // assistant should be answering).
        additionalProperties: false,
        required: [] as string[],
      },
      annotations: { title: "List sessions", readOnlyHint: true },
      call: (input) => deps.sessions.list(asQueryParams(input)),
    },
    {
      name: "get_session",
      description:
        "Get one session in full: its metadata plus every turn, and within each turn every " +
        "tool call with name, duration in milliseconds, and whether it errored. Use after " +
        "list_sessions to explain what a session actually did.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "Session UUID from list_sessions." } },
        required: ["id"],
        additionalProperties: false,
      },
      annotations: { title: "Get one session", readOnlyHint: true },
      call: (input) => {
        const id = input["id"];
        if (typeof id !== "string" || id === "")
          throw new ApiError("VALIDATION", "id is required and must be a session UUID string.");
        return deps.sessions.detail(id);
      },
    },
    {
      name: "get_digest",
      description:
        "Get the most recent weekly usage digest — a five-bullet engineering report over the " +
        "prior week's totals — with the week it covers, the model that wrote it, and when. " +
        "Returns { digest: null } when none has been generated yet; that is not an error.",
      inputSchema: EMPTY_INPUT,
      annotations: { title: "Get the latest digest", readOnlyHint: true },
      call: () => deps.llmController.latestDigest(),
    },
    {
      // The one write verb, absent from REST. 03-api.md makes that asymmetry
      // deliberate: it mirrors Span's own MCP plane, whose write verbs have no
      // REST equivalent, so "why would MCP and REST differ?" has an answer.
      name: "regenerate_digest",
      description:
        "Queue a regeneration of the latest weekly digest. Returns immediately with the " +
        "queued job id — generation happens in the background and calls a model, so poll " +
        "get_digest afterwards rather than expecting the new text here. Regenerating a week " +
        "REPLACES that week's digest. Fails when no LLM provider is configured.",
      inputSchema: EMPTY_INPUT,
      annotations: { title: "Regenerate the weekly digest", readOnlyHint: false, destructiveHint: false },
      call: async () => {
        if (!deps.llm.available)
          throw new ApiError(
            "LLM_UNAVAILABLE",
            `No LLM provider is available (resolved '${deps.llm.providerName}'), so a digest ` +
              "cannot be generated. Every read tool still works.",
          );
        const job = await deps.digestQueue.add(
          "regenerate",
          {},
          { removeOnComplete: 10, removeOnFail: 50, attempts: 2 },
        );
        return { queued: true, jobId: job.id ?? null };
      },
    },
  ];
}
