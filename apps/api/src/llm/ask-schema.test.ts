// The ask schema and the /query validator are two descriptions of ONE contract,
// written in two languages and read by two different consumers — a model and a
// server. When they disagree, the model obeys its schema and the server rejects
// the result, which the user experiences as "the assistant is broken" and which
// no test of either side alone can see.
//
// So this enumerates the schema's own enums — read OUT of the built schema
// object, not re-listed here — and runs every combination through the real
// validator. Re-listing them would be the hand list that missed members in
// M3/M4/M5; reading them means a metric added to the catalog is covered the
// moment it appears.
//
// It found one real divergence on the way in: the schema offered `op: "IN"`
// while typing `value` as a string, and the validator requires an array for IN
// — so any model that obeyed the schema and used IN produced a draft the server
// could only reject. IN is now absent from the model-facing schema.
import { describe, expect, it } from "vitest";
import { askSchema } from "core";
import { ApiError } from "../common/errors.ts";
import { metricById, METRICS } from "../query/metrics.catalog.ts";
import { validateQuery } from "../query/query.validate.ts";
import { ASK_LIMIT, promptCatalog } from "./ask.service.ts";

const schema = askSchema(promptCatalog()) as Record<string, never>;

/** Walks the built schema by path, so a rename in askSchema breaks this file
 *  loudly instead of silently reducing it to zero cases. */
function at(...path: string[]): Record<string, unknown> {
  let node: Record<string, unknown> = schema;
  for (const key of path) {
    const next = node[key];
    if (next === undefined || typeof next !== "object" || next === null)
      throw new Error(`ask schema has no node at ${path.join(".")}`);
    node = next as Record<string, unknown>;
  }
  return node;
}
const enumAt = (...path: string[]): unknown[] => {
  const values = at(...path)["enum"];
  if (!Array.isArray(values) || values.length === 0)
    throw new Error(`ask schema has no non-empty enum at ${path.join(".")}`);
  return values;
};

const METRIC_IDS = enumAt("properties", "metrics", "items") as string[];
const GROUP_BYS = enumAt("properties", "groupBy") as (string | null)[];
const GRANULARITIES = enumAt(
  "properties",
  "timeDimension",
  "properties",
  "granularity",
) as (string | null)[];
const FILTER_FIELDS = enumAt("properties", "filters", "items", "properties", "field") as string[];
const FILTER_OPS = enumAt("properties", "filters", "items", "properties", "op") as string[];

/** A schema-conforming value per field: the schema types every filter value as
 *  a plain string, so these are strings. `session.started_at` must also be a
 *  real calendar date, which is the validator's rule, not the schema's. */
const VALUE: Record<string, string> = {
  "project.id": "p-busy",
  "project.path": "Users.demo.Projects.busy",
  "session.model": "claude-opus-5",
  "session.shape": "one-shot",
  "session.git_branch": "main",
  "session.started_at": "2026-05-04",
  "tool.name": "Bash",
};

const body = (over: Record<string, unknown>): Record<string, unknown> => ({
  metrics: ["sessions.count"],
  groupBy: null,
  filters: [],
  timeDimension: { granularity: "day", start: "2026-05-01", end: "2026-05-31" },
  limit: ASK_LIMIT,
  cursor: null,
  fresh: false,
  ...over,
});

/** null when accepted, else the validator's own message. */
function reject(over: Record<string, unknown>): string | null {
  try {
    validateQuery(body(over));
    return null;
  } catch (error) {
    return error instanceof ApiError ? error.message : `NOT AN ApiError: ${String(error)}`;
  }
}

describe("the ask schema names exactly the catalog", () => {
  it("offers every catalog metric and nothing else", () => {
    // Enumerated from the catalog, which is the source of truth for what the
    // server can compute. A metric added there and missing here is a metric no
    // question can ever reach.
    expect([...METRIC_IDS].sort()).toEqual(METRICS.map((metric) => metric.id).sort());
  });

  it("offers every groupBy some metric supports, and nothing else", () => {
    const supported = [...new Set(METRICS.flatMap((metric) => metric.groupBys))].sort();
    expect(GROUP_BYS.filter((value) => value !== null).sort()).toEqual(supported);
    // null must be offered: it is what a ranking question needs (one row per
    // group over the whole window), and without it a "which project cost the
    // most" arrives as thirty rows per project.
    expect(GROUP_BYS).toContain(null);
  });
});

describe("everything the schema permits, the validator accepts", () => {
  it.each(METRIC_IDS)("accepts metric %s", (id) => {
    expect(reject({ metrics: [id] })).toBeNull();
  });

  it.each(GRANULARITIES.map((value) => [String(value), value] as const))(
    "accepts granularity %s",
    (_label, granularity) => {
      expect(
        reject({ timeDimension: { granularity, start: "2026-05-01", end: "2026-05-31" } }),
      ).toBeNull();
    },
  );

  // groupBy is per-metric: the schema offers the UNION, because JSON Schema
  // cannot make one property's enum depend on another's value. Each pair is
  // therefore either accepted, or rejected for exactly the one reason the
  // re-prompt can fix — never for a surprise.
  it.each(
    METRIC_IDS.flatMap((id) => GROUP_BYS.map((groupBy) => [id, String(groupBy), groupBy] as const)),
  )("resolves metric %s × groupBy %s", (id, _label, groupBy) => {
    const message = reject({ metrics: [id], groupBy });
    const supported = groupBy === null || metricById(id)!.groupBys.includes(groupBy as never);
    if (supported) expect(message).toBeNull();
    else expect(message).toContain(`cannot be grouped by '${String(groupBy)}'`);
  });

  it.each(
    FILTER_FIELDS.flatMap((field) => FILTER_OPS.map((op) => [field, op] as const)),
  )("resolves filter %s %s", (field, op) => {
    // tool.name only applies to tool metrics — pairing it with a session metric
    // is a filter that would half-apply, and the validator says so.
    const metrics = field === "tool.name" ? ["tools.calls"] : ["sessions.count"];
    const message = reject({ metrics, filters: [{ field, op, value: VALUE[field] }] });
    if (message === null) return;
    // The only permitted rejection: this field does not take this operator.
    // Anything else — a value shape the schema produced but the validator
    // refuses — is the divergence this file exists to catch.
    expect(message).toContain(`is not valid on '${field}'`);
  });
});

describe("the ops deliberately withheld from the model", () => {
  it("withholds exactly IN, and for the stated reason", () => {
    // The validator's full op set, enumerated from its own error message rather
    // than re-listed: asking for an impossible op makes it print what IS valid.
    const all = new Set<string>();
    for (const field of FILTER_FIELDS) {
      const message = reject({
        metrics: field === "tool.name" ? ["tools.calls"] : ["sessions.count"],
        filters: [{ field, op: "NOPE", value: VALUE[field] }],
      });
      const listed = message?.match(/Valid ops for that field: (.+)\.$/)?.[1];
      for (const op of (listed ?? "").split(", ")) if (op !== "") all.add(op);
    }
    expect(all.size).toBeGreaterThan(0);
    const withheld = [...all].filter((op) => !FILTER_OPS.includes(op)).sort();
    // IN needs an ARRAY value; the schema types every value as a string. If a
    // future edit withholds a second op, this fails and the reduction has to be
    // stated rather than absorbed.
    expect(withheld).toEqual(["IN"]);
  });
});
