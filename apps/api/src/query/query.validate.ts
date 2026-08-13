// Request validation for POST /query, hand-rolled rather than
// class-validator + ValidationPipe. 03-api.md demands four *different* error
// codes (UNKNOWN_FIELD / INVALID_METRIC / INVALID_FILTER / INVALID_CURSOR)
// with messages that say what IS valid; class-validator's whitelist emits one
// generic 400 and would need a custom decorator plus filter mapping per code
// to get there — more machinery than the ~150 lines it would replace, and the
// intake endpoints already validate this way.
import { CursorError, decodeCursor, encodeCursor } from "core";
import { isDateString } from "../common/dates.ts";
import { ApiError } from "../common/errors.ts";
import { metricById, metricIds, type GroupByDim } from "./metrics.catalog.ts";
import {
  DEFAULT_LIMIT,
  MAX_FILTERS,
  MAX_LIMIT,
  MAX_METRICS,
  type FilterField,
  type FilterOp,
  type Granularity,
  type QueryFilter,
  type QueryRequest,
  type RowKey,
} from "./query.types.ts";

const TOP_LEVEL = new Set([
  "metrics",
  "groupBy",
  "filters",
  "timeDimension",
  "limit",
  "cursor",
  "fresh",
]);
export const GROUP_BYS: GroupByDim[] = ["project", "model", "tool", "shape"];
export const GRANULARITIES: Granularity[] = ["hour", "day", "week", "month"];

/** field → the ops it accepts. The op table IS the filter contract. */
export const FIELD_OPS: Record<FilterField, FilterOp[]> = {
  "project.id": ["EQ", "IN"],
  "project.path": ["EQ", "IN", "DESCENDANT_OF"],
  "session.model": ["EQ", "IN"],
  "session.shape": ["EQ", "IN"],
  "session.git_branch": ["EQ", "IN"],
  "session.started_at": ["GTE", "LTE"],
  "tool.name": ["EQ", "IN"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknown(body: Record<string, unknown>, allowed: Set<string>, where: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.has(key))
      throw new ApiError(
        "UNKNOWN_FIELD",
        `Unknown field '${key}' in ${where}. Valid fields: ${[...allowed].join(", ")}.`,
        { field: where === "the request body" ? key : `${where}.${key}` },
      );
  }
}

function validateDate(value: unknown, field: string): string {
  // isDateString rejects date-SHAPED strings that are not dates (2026-02-30);
  // those used to reach Postgres and come back as a 500.
  if (!isDateString(value))
    throw new ApiError(
      "VALIDATION",
      `${field} must be an inclusive calendar date as YYYY-MM-DD, e.g. 2026-05-01.`,
      { field },
    );
  return value;
}

function validateMetrics(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_METRICS)
    throw new ApiError(
      "VALIDATION",
      `metrics must be an array of 1–${MAX_METRICS} metric ids. Valid ids: ${metricIds().join(", ")}.`,
      { field: "metrics" },
    );
  const out: string[] = [];
  raw.forEach((id, i) => {
    if (typeof id !== "string" || metricById(id) === undefined)
      throw new ApiError(
        "INVALID_METRIC",
        `Unknown metric id ${JSON.stringify(id)}. Valid ids: ${metricIds().join(", ")}.`,
        { field: `metrics[${i}]` },
      );
    if (out.includes(id))
      throw new ApiError("VALIDATION", `Metric '${id}' is requested twice.`, {
        field: `metrics[${i}]`,
      });
    out.push(id);
  });
  return out;
}

function validateGroupBy(raw: unknown, metrics: string[]): GroupByDim | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || !GROUP_BYS.includes(raw as GroupByDim))
    throw new ApiError(
      "VALIDATION",
      `groupBy must be one of ${GROUP_BYS.join(", ")}, or null for a single total row.`,
      { field: "groupBy" },
    );
  const dim = raw as GroupByDim;
  for (const id of metrics) {
    const metric = metricById(id)!;
    if (!metric.groupBys.includes(dim))
      throw new ApiError(
        "INVALID_METRIC",
        `Metric '${id}' cannot be grouped by '${dim}'. It supports: ${metric.groupBys.join(", ")}.`,
        { field: "groupBy" },
      );
  }
  return dim;
}

function validateFilter(raw: unknown, index: number, metrics: string[]): QueryFilter {
  if (!isRecord(raw))
    throw new ApiError("VALIDATION", "Each filter must be an object { field, op, value }.", {
      field: `filters[${index}]`,
    });
  rejectUnknown(raw, new Set(["field", "op", "value"]), `filters[${index}]`);

  const field = raw["field"];
  if (typeof field !== "string" || !(field in FIELD_OPS))
    throw new ApiError(
      "INVALID_FILTER",
      `Unknown filter field ${JSON.stringify(field)}. Valid fields: ${Object.keys(FIELD_OPS).join(", ")}.`,
      { field: `filters[${index}].field` },
    );
  const typedField = field as FilterField;

  const op = raw["op"];
  if (typeof op !== "string" || !FIELD_OPS[typedField].includes(op as FilterOp))
    throw new ApiError(
      "INVALID_FILTER",
      `Operator ${JSON.stringify(op)} is not valid on '${typedField}'. Valid ops for that field: ${FIELD_OPS[typedField].join(", ")}.`,
      { field: `filters[${index}].op` },
    );
  const typedOp = op as FilterOp;

  // A tool-name filter over a session metric would silently apply to some
  // metrics in the response and not others; reject instead of half-filtering.
  if (typedField === "tool.name") {
    const offender = metrics.find((id) => metricById(id)!.source !== "tool_calls");
    if (offender !== undefined)
      throw new ApiError(
        "INVALID_FILTER",
        `Filter 'tool.name' only applies to tool metrics, but '${offender}' is measured over sessions. Drop the filter or query tool metrics only.`,
        { field: `filters[${index}].field` },
      );
  }

  const value = raw["value"];
  if (typedOp === "IN") {
    if (!Array.isArray(value) || value.length === 0 || value.some((v) => typeof v !== "string"))
      throw new ApiError("INVALID_FILTER", `IN on '${typedField}' needs a non-empty array of strings.`, {
        field: `filters[${index}].value`,
      });
    return { field: typedField, op: typedOp, value: value as string[] };
  }
  if (typeof value !== "string" || value === "")
    throw new ApiError("INVALID_FILTER", `${typedOp} on '${typedField}' needs a non-empty string value.`, {
      field: `filters[${index}].value`,
    });
  if (typedField === "session.started_at") validateDate(value, `filters[${index}].value`);
  return { field: typedField, op: typedOp, value };
}

function validateTimeDimension(raw: unknown): QueryRequest["timeDimension"] {
  if (!isRecord(raw))
    throw new ApiError(
      "VALIDATION",
      "timeDimension is required: { granularity: hour|day|week|month|null, start: YYYY-MM-DD, end: YYYY-MM-DD }.",
      { field: "timeDimension" },
    );
  rejectUnknown(raw, new Set(["granularity", "start", "end"]), "timeDimension");

  const granularityRaw = raw["granularity"] ?? null;
  if (granularityRaw !== null && !GRANULARITIES.includes(granularityRaw as Granularity))
    throw new ApiError(
      "VALIDATION",
      `timeDimension.granularity must be one of ${GRANULARITIES.join(", ")}, or null for one total row.`,
      { field: "timeDimension.granularity" },
    );

  const start = validateDate(raw["start"], "timeDimension.start");
  const end = validateDate(raw["end"], "timeDimension.end");
  if (end < start)
    throw new ApiError("VALIDATION", `timeDimension.end (${end}) is before start (${start}).`, {
      field: "timeDimension.end",
    });
  return { granularity: granularityRaw as Granularity | null, start, end };
}

export function validateQuery(body: unknown): QueryRequest {
  if (!isRecord(body)) throw new ApiError("VALIDATION", "Body must be a JSON object.");
  rejectUnknown(body, TOP_LEVEL, "the request body");

  const metrics = validateMetrics(body["metrics"]);
  const groupBy = validateGroupBy(body["groupBy"], metrics);

  const filtersRaw = body["filters"] ?? [];
  if (!Array.isArray(filtersRaw) || filtersRaw.length > MAX_FILTERS)
    throw new ApiError("VALIDATION", `filters must be an array of at most ${MAX_FILTERS} filters.`, {
      field: "filters",
    });
  const filters = filtersRaw.map((f, i) => validateFilter(f, i, metrics));

  const timeDimension = validateTimeDimension(body["timeDimension"]);

  const limitRaw = body["limit"] ?? DEFAULT_LIMIT;
  if (typeof limitRaw !== "number" || !Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > MAX_LIMIT)
    throw new ApiError("VALIDATION", `limit must be an integer between 1 and ${MAX_LIMIT}.`, {
      field: "limit",
    });

  const cursorRaw = body["cursor"] ?? null;
  if (cursorRaw !== null && typeof cursorRaw !== "string")
    throw new ApiError("VALIDATION", "cursor must be the nextCursor string from a previous page, or null.", {
      field: "cursor",
    });
  if (cursorRaw !== null) decodeRowKey(cursorRaw); // fail fast on a tampered cursor

  const freshRaw = body["fresh"] ?? false;
  if (typeof freshRaw !== "boolean")
    throw new ApiError("VALIDATION", "fresh must be a boolean.", { field: "fresh" });

  return { metrics, groupBy, filters, timeDimension, limit: limitRaw, cursor: cursorRaw, fresh: freshRaw };
}

// The page key needs three components (group label, group key, time bucket)
// but the core cursor codec carries two, so the group pair rides as a JSON
// array — unambiguous for any label, unlike a delimiter that a project name
// could contain.
export function encodeRowKey(key: RowKey): string {
  return encodeCursor({ sortKey: JSON.stringify([key.label, key.key]), id: key.bucket });
}

export function decodeRowKey(cursor: string): RowKey {
  let payload;
  try {
    payload = decodeCursor(cursor);
  } catch (e) {
    if (e instanceof CursorError)
      throw new ApiError("INVALID_CURSOR", `Cursor is not usable: ${e.message}. Start from cursor: null.`, {
        field: "cursor",
      });
    throw e;
  }
  let group: unknown;
  try {
    group = JSON.parse(String(payload.sortKey));
  } catch {
    throw new ApiError("INVALID_CURSOR", "Cursor group key is malformed. Start from cursor: null.", {
      field: "cursor",
    });
  }
  if (!Array.isArray(group) || group.length !== 2 || group.some((g) => typeof g !== "string"))
    throw new ApiError("INVALID_CURSOR", "Cursor group key is malformed. Start from cursor: null.", {
      field: "cursor",
    });
  return { label: group[0] as string, key: group[1] as string, bucket: payload.id };
}
