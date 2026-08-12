// SQL construction for POST /query. Pure: every function here takes a plan
// and returns { text, params } — no pool, so the shapes are unit-testable.
//
// The shape of every query is the same: a `base` CTE that labels each row with
// its page key (group label, group key, time bucket), then either an aggregate
// over that CTE (metrics Postgres can sum) or the raw values (metrics
// packages/core computes). Labelling in the CTE means the keyset predicate is
// an ordinary WHERE over named columns instead of a repeated expression.
import type { MetricDef, MetricSource } from "./metrics.catalog.ts";
import type { QueryRequest, RowKey } from "./query.types.ts";

export interface Sql {
  text: string;
  params: unknown[];
}

export class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

export interface Plan {
  req: QueryRequest;
  tz: string;
  /** null = no project restriction; [] never reaches SQL (empty result). */
  projectIds: string[] | null;
  /** exclusive lower bound — the cursor */
  after: RowKey | null;
  /** inclusive upper bound — the last key of the page */
  through: RowKey | null;
}

function timeColumn(source: MetricSource): string {
  // Each metric is counted in the period it happened: a tool call belongs to
  // the bucket of its own timestamp, not of its session's start.
  return source === "sessions" ? "s.started_at" : "tc.started_at";
}

function bucketExpr(source: MetricSource, plan: Plan, p: Params): string {
  const granularity = plan.req.timeDimension.granularity;
  if (granularity === null) return `''::text`;
  // Labels stay lexicographically ordered, which is what the keyset cursor
  // compares. Hour buckets carry the hour; coarser ones are plain dates.
  const format = granularity === "hour" ? `'YYYY-MM-DD"T"HH24:00'` : `'YYYY-MM-DD'`;
  return `to_char(date_trunc('${granularity}', ${timeColumn(source)} at time zone ${p.add(plan.tz)}), ${format})`;
}

function groupExprs(source: MetricSource, plan: Plan): { label: string; key: string } {
  switch (plan.req.groupBy) {
    case "project":
      // Grouped by project id, LABELLED by leaf name: 27 of this machine's
      // project dirs share the leaf name "1", so grouping by name alone would
      // fold unrelated projects into one row.
      return { label: `coalesce(p.name, '(unknown)')`, key: `s.project_id` };
    case "model":
      return { label: `coalesce(s.model, '(unknown)')`, key: `''::text` };
    case "shape":
      return { label: `coalesce(s.shape, '(unknown)')`, key: `''::text` };
    case "tool":
      return { label: `tc.name`, key: `''::text` };
    default:
      return { label: `''::text`, key: `''::text` };
  }
}

function fromClause(source: MetricSource, plan: Plan): string {
  const project = plan.req.groupBy === "project" ? " join projects p on p.id = s.project_id" : "";
  return source === "sessions"
    ? `sessions s${project}`
    : `tool_calls tc join sessions s on s.id = tc.session_id${project}`;
}

function whereClauses(source: MetricSource, plan: Plan, p: Params): string[] {
  const tsCol = timeColumn(source);
  const tz = p.add(plan.tz);
  const { start, end } = plan.req.timeDimension;
  // Inclusive end date = everything before the following local midnight.
  const where = [
    `${tsCol} >= (${p.add(start)}::date)::timestamp at time zone ${tz}`,
    `${tsCol} < ((${p.add(end)}::date) + 1)::timestamp at time zone ${tz}`,
  ];

  if (plan.projectIds !== null) where.push(`s.project_id = any(${p.add(plan.projectIds)})`);

  for (const filter of plan.req.filters) {
    const values = Array.isArray(filter.value) ? filter.value : [filter.value];
    switch (filter.field) {
      case "session.model":
        where.push(`s.model = any(${p.add(values)})`);
        break;
      case "session.shape":
        where.push(`s.shape = any(${p.add(values)})`);
        break;
      case "session.git_branch":
        where.push(`s.git_branch = any(${p.add(values)})`);
        break;
      case "session.started_at":
        where.push(
          filter.op === "GTE"
            ? `s.started_at >= (${p.add(filter.value)}::date)::timestamp at time zone ${p.add(plan.tz)}`
            : `s.started_at < ((${p.add(filter.value)}::date) + 1)::timestamp at time zone ${p.add(plan.tz)}`,
        );
        break;
      case "tool.name":
        if (source === "tool_calls") where.push(`tc.name = any(${p.add(values)})`);
        break;
      default: // project.id / project.path resolved into plan.projectIds
        break;
    }
  }
  return where;
}

/** Columns each source's base CTE must expose for the aggregates below. */
function baseColumns(source: MetricSource, plan: Plan, p: Params, bounds: boolean): string {
  if (source === "sessions")
    return `s.input_tokens, s.output_tokens, s.cache_read_tokens, s.est_cost_usd, s.turn_count,
       s.started_at, s.ended_at`;
  return `tc.is_error, tc.duration_ms, extract(epoch from tc.started_at) * 1000 as start_ms,
       to_char(date_trunc('day', tc.started_at at time zone ${p.add(plan.tz)}), 'YYYY-MM-DD') as day${
         bounds ? `,\n       ${bucketBounds(plan, p)}` : ""
       }`;
}

/**
 * The bucket's own window as epoch ms, so focus.time can clip an interval that
 * runs past the end of its bucket. Built in SQL because only Postgres knows how
 * `date_trunc` landed in this timezone; the round trip through `at time zone`
 * converts the local bucket edge back to an instant, DST included.
 */
function bucketBounds(plan: Plan, p: Params): string {
  const granularity = plan.req.timeDimension.granularity;
  if (granularity === null) return `null::float8 as bucket_start_ms, null::float8 as bucket_end_ms`;
  const local = (tz: string) => `date_trunc('${granularity}', tc.started_at at time zone ${tz})`;
  return (
    `extract(epoch from (${local(p.add(plan.tz))} at time zone ${p.add(plan.tz)})) * 1000 as bucket_start_ms, ` +
    `extract(epoch from ((${local(p.add(plan.tz))} + interval '1 ${granularity}') at time zone ${p.add(plan.tz)})) * 1000 as bucket_end_ms`
  );
}

/** `bounds` adds the bucket window, which only focus.time reads — every other
 *  query would pay two date_trunc round trips per tool-call row for nothing. */
function baseCte(source: MetricSource, plan: Plan, p: Params, bounds = false): string {
  const group = groupExprs(source, plan);
  // param order matters: the CTE's own params must be added before the outer
  // query's, so bucket/group/columns are built here in textual order.
  const label = `${group.label} as grp_label`;
  const key = `${group.key} as grp_key`;
  const bucket = `${bucketExpr(source, plan, p)} as bucket`;
  const columns = baseColumns(source, plan, p, bounds);
  const where = whereClauses(source, plan, p);
  return `select ${label}, ${key}, ${bucket}, ${columns} from ${fromClause(source, plan)} where ${where.join(" and ")}`;
}

function keysetWhere(plan: Plan, p: Params): string[] {
  const bounds: string[] = [];
  if (plan.after !== null)
    bounds.push(
      `(grp_label, grp_key, bucket) > (${p.add(plan.after.label)}, ${p.add(plan.after.key)}, ${p.add(plan.after.bucket)})`,
    );
  if (plan.through !== null)
    bounds.push(
      `(grp_label, grp_key, bucket) <= (${p.add(plan.through.label)}, ${p.add(plan.through.key)}, ${p.add(plan.through.bucket)})`,
    );
  return bounds;
}

/**
 * The page's ordered keys: a UNION over every source the request touches, so a
 * bucket that exists only in tool_calls still gets a row. One ordering for the
 * whole page means the merge afterwards never re-sorts and never has to
 * reconcile Postgres collation with JavaScript's.
 */
export function keysQuery(sources: MetricSource[], plan: Plan): Sql {
  const p = new Params();
  const ctes: string[] = [];
  const selects: string[] = [];
  sources.forEach((source, i) => {
    ctes.push(`b${i} as (${baseCte(source, plan, p)})`);
    const bounds = keysetWhere(plan, p);
    // `distinct` per branch, not just UNION's dedupe: with a single source
    // there is no UNION, and the branch would emit one key per base ROW.
    selects.push(
      `select distinct grp_label, grp_key, bucket from b${i}${bounds.length > 0 ? ` where ${bounds.join(" and ")}` : ""}`,
    );
  });
  const limit = p.add(plan.req.limit + 1); // +1 answers "is there another page?"
  return {
    text: `with ${ctes.join(", ")} ${selects.join(" union ")} order by 1, 2, 3 limit ${limit}`,
    params: p.values,
  };
}

/** Aggregates Postgres can compute, one column per metric (m0, m1, …). */
export function aggregateQuery(source: MetricSource, metrics: MetricDef[], plan: Plan): Sql {
  const p = new Params();
  const cte = baseCte(source, plan, p);
  const columns = metrics.map((m, i) => `${m.aggregate} as m${i}`).join(", ");
  const bounds = keysetWhere(plan, p);
  return {
    text: `with base as (${cte})
           select grp_label, grp_key, bucket, ${columns} from base
           ${bounds.length > 0 ? `where ${bounds.join(" and ")}` : ""}
           group by 1, 2, 3 order by 1, 2, 3`,
    params: p.values,
  };
}

/** Raw per-session values for the percentile metrics (computed in core). */
export function rawValuesQuery(metrics: MetricDef[], plan: Plan): Sql {
  const p = new Params();
  const cte = baseCte("sessions", plan, p);
  const columns = metrics.map((m, i) => `${m.value} as v${i}`).join(", ");
  const bounds = keysetWhere(plan, p);
  return {
    text: `with base as (${cte})
           select grp_label, grp_key, bucket, ${columns} from base
           ${bounds.length > 0 ? `where ${bounds.join(" and ")}` : ""}`,
    params: p.values,
  };
}

/** Raw tool-call intervals for focus.time (merged in core). */
export function focusQuery(plan: Plan): Sql {
  const p = new Params();
  const cte = baseCte("tool_calls", plan, p, true);
  const bounds = keysetWhere(plan, p);
  return {
    text: `with base as (${cte})
           select grp_label, grp_key, bucket, day, start_ms, duration_ms,
                  bucket_start_ms, bucket_end_ms from base
           ${bounds.length > 0 ? `where ${bounds.join(" and ")}` : ""}`,
    params: p.values,
  };
}
