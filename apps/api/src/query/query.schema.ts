// The `/query` request body as a JSON Schema, built from the validator's own
// tables and the metric catalog.
//
// It exists because that body is now published to TWO audiences — Swagger's
// `@ApiBody` and the MCP `query_metrics` tool — and both were going to be
// hand-written. The `@ApiBody` copy had already drifted: it listed the groupBy
// enum by hand, and its filter `op` enum was a fixed list. A third hand-written
// copy for MCP would have been the M7 lesson repeated with a straight face.
//
// Derived, so a metric added to the catalog or an operator added to FIELD_OPS
// appears in both surfaces with no edit here.
import { METRICS } from "./metrics.catalog.ts";
import { DEFAULT_LIMIT, MAX_FILTERS, MAX_LIMIT, MAX_METRICS } from "./query.types.ts";
import { FIELD_OPS, GRANULARITIES, GROUP_BYS } from "./query.validate.ts";

/** Every operator any field accepts. The per-field table is the real contract
 *  (JSON Schema cannot express "this op only on that field"), so the union is
 *  the honest published enum and `filterFieldOps()` below documents the rest. */
const ALL_OPS = [...new Set(Object.values(FIELD_OPS).flat())].sort();

/** The op table as prose, for a description field. A caller that reads only the
 *  schema will still be corrected by the validator; a caller that reads this
 *  will not need to be. */
export function filterFieldOps(): string {
  return Object.entries(FIELD_OPS)
    .map(([field, ops]) => `${field}: ${ops.join("/")}`)
    .join("; ");
}

/** The metric catalog as one line per metric, units included. Written for a
 *  reader that cannot call `GET /metadata/metrics` — which is every MCP client. */
export function metricCatalogLines(): string {
  return METRICS.map((metric) => `${metric.id} (${metric.unit}) — ${metric.name}`).join("; ");
}

export function queryBodyJsonSchema(): Record<string, unknown> {
  return {
    type: "object",
    required: ["metrics", "timeDimension"],
    properties: {
      metrics: {
        type: "array",
        minItems: 1,
        maxItems: MAX_METRICS,
        items: { type: "string", enum: METRICS.map((metric) => metric.id) },
        description: `Metric ids. Units: ${metricCatalogLines()}`,
      },
      groupBy: {
        type: ["string", "null"],
        enum: [...GROUP_BYS, null],
        description:
          "One row per group instead of one total row. A metric only supports " +
          "the dimensions listed in its catalog entry.",
      },
      filters: {
        type: "array",
        maxItems: MAX_FILTERS,
        items: {
          type: "object",
          required: ["field", "op", "value"],
          properties: {
            field: { type: "string", enum: Object.keys(FIELD_OPS) },
            op: { type: "string", enum: ALL_OPS },
            // IN is the only op taking an array, which is why the union is here
            // and not in the model-facing ask schema (see core/prompts.ts).
            value: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
          },
          description: `Valid operators per field — ${filterFieldOps()}. IN takes an array of strings; every other operator takes one string.`,
        },
      },
      timeDimension: {
        type: "object",
        required: ["start", "end"],
        properties: {
          granularity: {
            type: ["string", "null"],
            enum: [...GRANULARITIES, null],
            description: "Time bucket, or null for a single total row over the window.",
          },
          start: { type: "string", description: "inclusive YYYY-MM-DD", example: "2026-05-01" },
          end: { type: "string", description: "inclusive YYYY-MM-DD", example: "2026-08-12" },
        },
      },
      limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT },
      cursor: {
        type: ["string", "null"],
        description: "nextCursor from the previous page, or null for the first page.",
      },
      fresh: { type: "boolean", default: false, description: "Bypass the cache read." },
    },
  };
}
