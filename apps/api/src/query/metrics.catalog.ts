// The ONLY place metric semantics live (01-domain.md §Metric catalog). Both
// frontends build their pickers from GET /metadata/metrics, so a metric added
// here appears in the UI with no frontend change.
//
// `source` picks the table; `strategy` picks who computes it:
//   sql         — a Postgres aggregate over the grouped rows
//   quickselect — raw per-session values fetched, percentile taken in
//                 packages/core (deliberately NOT percentile_cont: the
//                 algorithm is the point)
//   intervals   — raw tool-call intervals merged in packages/core

export type MetricUnit = "count" | "tokens" | "usd" | "seconds" | "ratio";
export type GroupByDim = "project" | "model" | "tool" | "shape";
export type MetricSource = "sessions" | "tool_calls";
export type MetricStrategy = "sql" | "quickselect" | "intervals";

export interface MetricDef {
  id: string;
  name: string;
  unit: MetricUnit;
  /** Tooltip text, verbatim from 01-domain.md — the UI renders it as-is. */
  description: string;
  groupBys: GroupByDim[];
  source: MetricSource;
  strategy: MetricStrategy;
  /** strategy "sql": the aggregate expression over the source table. */
  aggregate?: string;
  /** strategy "quickselect": the per-row value expression + the percentile. */
  value?: string;
  percentile?: number;
}

// Ratios are float8 with an explicit zero-denominator guard where one can
// actually fire: 01-domain.md requires null (rendered "–"), never 0, when
// there is nothing to divide by. `tools.error_rate` needs no guard — a group
// only exists because it has rows, so count(*) >= 1; its null comes from the
// bucket having no tool calls at all, which leaves the key out of the result
// entirely and the merge fills null.
const ERROR_RATE = "sum(case when is_error then 1 else 0 end)::float8 / count(*)";
const HIT_RATIO =
  "case when coalesce(sum(cache_read_tokens), 0) + coalesce(sum(input_tokens), 0) = 0 then null " +
  "else sum(cache_read_tokens)::float8 / (sum(cache_read_tokens) + sum(input_tokens)) end";

export const METRICS: readonly MetricDef[] = [
  {
    id: "sessions.count",
    name: "Sessions",
    unit: "count",
    description: "Claude Code conversations started in this period.",
    groupBys: ["project", "model", "shape"],
    source: "sessions",
    strategy: "sql",
    aggregate: "count(*)",
  },
  {
    id: "tokens.total",
    name: "Total tokens",
    unit: "tokens",
    description:
      "Input + output tokens across all requests, including subagents. Cache reads and writes are counted separately.",
    groupBys: ["project", "model"],
    source: "sessions",
    strategy: "sql",
    aggregate: "sum(input_tokens + output_tokens)",
  },
  {
    id: "tokens.output",
    name: "Output tokens",
    unit: "tokens",
    description: "Tokens Claude generated.",
    groupBys: ["project", "model"],
    source: "sessions",
    strategy: "sql",
    aggregate: "sum(output_tokens)",
  },
  {
    id: "tokens.cache_read",
    name: "Cache-read tokens",
    unit: "tokens",
    description: "Input served from prompt cache instead of being reprocessed — the cheap kind.",
    groupBys: ["project", "model"],
    source: "sessions",
    strategy: "sql",
    aggregate: "sum(cache_read_tokens)",
  },
  {
    id: "cost.estimated",
    name: "Est. cost",
    unit: "usd",
    description:
      "Estimated from public per-token prices for each model. Estimate only — your plan may bill differently.",
    groupBys: ["project", "model"],
    source: "sessions",
    strategy: "sql",
    aggregate: "sum(est_cost_usd)",
  },
  {
    id: "session.duration.p50",
    name: "Median session length",
    unit: "seconds",
    description: "Wall-clock time from a session's first record to its last.",
    groupBys: ["project"],
    source: "sessions",
    strategy: "quickselect",
    value: "extract(epoch from (ended_at - started_at))",
    percentile: 50,
  },
  {
    id: "session.duration.p90",
    name: "P90 session length",
    unit: "seconds",
    description: "Wall-clock time from a session's first record to its last.",
    groupBys: ["project"],
    source: "sessions",
    strategy: "quickselect",
    value: "extract(epoch from (ended_at - started_at))",
    percentile: 90,
  },
  {
    id: "turns.per_session.p50",
    name: "Median turns/session",
    unit: "count",
    description:
      "A turn is one prompt from you and everything Claude did before your next prompt.",
    groupBys: ["project"],
    source: "sessions",
    strategy: "quickselect",
    value: "turn_count",
    percentile: 50,
  },
  {
    id: "tools.calls",
    name: "Tool calls",
    unit: "count",
    description:
      "Individual tool invocations: file reads, edits, shell commands, searches, subagent launches.",
    groupBys: ["project", "tool"],
    source: "tool_calls",
    strategy: "sql",
    aggregate: "count(*)",
  },
  {
    id: "tools.error_rate",
    name: "Tool error rate",
    unit: "ratio",
    description: "Share of tool calls that returned an error.",
    groupBys: ["project", "tool"],
    source: "tool_calls",
    strategy: "sql",
    aggregate: ERROR_RATE,
  },
  {
    id: "focus.time",
    name: "Focus time",
    unit: "seconds",
    description:
      "Time Claude was actively working for you: overlapping tool activity merged, so parallel work isn't double-counted. Each call counts for at least 30 seconds.",
    groupBys: ["project"],
    source: "tool_calls",
    strategy: "intervals",
  },
  {
    id: "cache.hit_ratio",
    name: "Cache hit ratio",
    unit: "ratio",
    description: "cache-read ÷ (cache-read + fresh input). Higher is cheaper and faster.",
    groupBys: ["project", "model"],
    source: "sessions",
    strategy: "sql",
    aggregate: HIT_RATIO,
  },
];

// Dashboard slots. The server decides which metric fills each UI slot so the
// web app can ship slot names instead of metric ids — 06-verification.md greps
// dist/ for a metric id as the "frontend hardcodes nothing" tripwire.
export const METRIC_ROLES = {
  "kpi.tokens": "tokens.total",
  "kpi.cost": "cost.estimated",
  "kpi.sessions": "sessions.count",
  "kpi.focus": "focus.time",
  // Slot names deliberately avoid containing a metric id as a substring — CI
  // greps the web bundle for one, and "series.tokens.total" would trip it.
  "series.tokensTotal": "tokens.total",
  "series.tokensOutput": "tokens.output",
  "series.tokensCacheRead": "tokens.cache_read",
  "panel.tools": "tools.calls",
  "panel.toolErrors": "tools.error_rate",
  "panel.shapes": "sessions.count",
} as const satisfies Record<string, string>;

export type MetricRole = keyof typeof METRIC_ROLES;

const BY_ID = new Map(METRICS.map((m) => [m.id, m]));

export function metricById(id: string): MetricDef | undefined {
  return BY_ID.get(id);
}

export function metricIds(): string[] {
  return METRICS.map((m) => m.id);
}

/** Public (catalog) view: the internal SQL/strategy fields stay server-side. */
export interface CatalogEntry {
  id: string;
  name: string;
  unit: MetricUnit;
  description: string;
  groupBys: GroupByDim[];
}

export function catalog(): CatalogEntry[] {
  return METRICS.map(({ id, name, unit, description, groupBys }) => ({
    id,
    name,
    unit,
    description,
    groupBys: [...groupBys],
  }));
}

/** Focus time's floor: a tool call always covers at least this much time. */
export const FOCUS_MIN_MS = 30_000;
