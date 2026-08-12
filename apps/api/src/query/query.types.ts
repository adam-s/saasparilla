// The /query contract (03-api.md §POST /query), as types. A validated
// QueryRequest is fully normalized: defaults applied, so the executor and the
// cache key never have to think about "absent vs default".
import type { GroupByDim } from "./metrics.catalog.ts";

/** `hour` exists for the Overview focus heatmap (24 cells per day); the coarser
 *  buckets label as YYYY-MM-DD, hour labels as YYYY-MM-DDTHH:00 (local). */
export type Granularity = "hour" | "day" | "week" | "month";
export type FilterOp = "EQ" | "IN" | "GTE" | "LTE" | "DESCENDANT_OF";

export type FilterField =
  | "project.id"
  | "project.path"
  | "session.model"
  | "session.shape"
  | "session.git_branch"
  | "session.started_at"
  | "tool.name";

export interface QueryFilter {
  field: FilterField;
  op: FilterOp;
  value: string | string[];
}

export interface TimeDimension {
  granularity: Granularity | null;
  /** inclusive YYYY-MM-DD, interpreted in the server timezone */
  start: string;
  end: string;
}

export interface QueryRequest {
  metrics: string[];
  groupBy: GroupByDim | null;
  filters: QueryFilter[];
  timeDimension: TimeDimension;
  limit: number;
  cursor: string | null;
  fresh: boolean;
}

export type MetricValue = number | null;

export interface QueryRow {
  group?: string;
  ts?: string;
  [metricId: string]: string | MetricValue | undefined;
}

export interface QueryAnnotations {
  [key: string]: { unit: string; name: string } | string | number;
  timezone: string;
  watermarkVersion: number;
}

export interface QueryResponse {
  rows: QueryRow[];
  annotations: QueryAnnotations;
  nextCursor: string | null;
}

/** The ordered page key: group label, group key (project id), time bucket. */
export interface RowKey {
  label: string;
  key: string;
  bucket: string;
}

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 500;
export const MAX_METRICS = 6;
export const MAX_FILTERS = 8;
