// Wire shapes from 03-api.md. Hand-written rather than generated: the API is
// small, and the type guards in client.ts have to be hand-written anyway.

export type MetricUnit = "count" | "tokens" | "usd" | "seconds" | "ratio"
export type GroupByDim = "project" | "model" | "tool" | "shape"
/** `hour` exists for the focus heatmap; it labels buckets YYYY-MM-DDTHH:00. */
export type Granularity = "hour" | "day" | "week" | "month"

export interface CatalogEntry {
  id: string
  name: string
  unit: MetricUnit
  description: string
  groupBys: GroupByDim[]
}

/** Slot name → metric id. The web knows slots; the server owns the ids. */
export type MetricRoles = Record<string, string>

export interface CatalogResponse {
  metrics: CatalogEntry[]
  roles: MetricRoles
}

export interface QueryFilter {
  field: string
  op: "EQ" | "IN" | "GTE" | "LTE" | "DESCENDANT_OF"
  value: string | string[]
}

export interface QueryRequest {
  metrics: string[]
  groupBy?: GroupByDim | null
  filters?: QueryFilter[]
  timeDimension: { granularity: Granularity | null; start: string; end: string }
  limit?: number
  cursor?: string | null
}

/** Metric values are numbers, or null where a bucket had no data. */
export type QueryRow = {
  group?: string
  ts?: string
} & Record<string, string | number | null | undefined>

export interface MetricAnnotation {
  unit: MetricUnit
  name: string
}

export interface QueryResponse {
  rows: QueryRow[]
  annotations: Record<string, MetricAnnotation | string | number>
  nextCursor: string | null
}

export interface ProjectNode {
  id: string
  name: string
  path: string
  sessions: number
  children: ProjectNode[]
}

export type RollupMode = "hierarchical" | "leaf-only"

export interface ProjectsResponse {
  tree: ProjectNode[]
  mode: RollupMode
}

export interface SessionRow {
  id: string
  title: string | null
  project: { id: string; name: string }
  startedAt: string
  endedAt: string | null
  durationSec: number | null
  turnCount: number
  model: string | null
  gitBranch: string | null
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number }
  estCostUsd: number | null
  shape: string | null
  active: boolean
}

export interface SessionsResponse {
  sessions: SessionRow[]
  nextCursor: string | null
}

export interface ToolCall {
  id: string
  name: string
  category: string
  startedAt: string
  durationMs: number | null
  isError: boolean
}

export interface Turn {
  idx: number
  startedAt: string
  endedAt: string | null
  promptChars: number
  tokens: { input: number; output: number }
  toolCalls: ToolCall[]
}

export interface SessionDetail extends SessionRow {
  ccVersion: string | null
  sidechainToolCalls: number
  shapeEvidence: string[]
}

export interface SessionDetailResponse {
  session: SessionDetail
  turns: Turn[]
}

export interface FeaturesResponse {
  llm: boolean
  llmProvider: string
  /** The server's analytics timezone — the calendar every date this app sends
   *  and every bucket label it receives is expressed in. Fetched before the
   *  first query because a window cannot be computed without it. */
  timezone: string
}

export interface IngestStatusResponse {
  /** When the scanner last confirmed the disk state — the freshness signal. */
  lastScanAt: string | null
  /** When ingested data last actually changed. */
  lastDataAt: string | null
  watermarkVersion: number
}

export interface Digest {
  weekStart: string
  bodyMd: string
  model: string
  generatedAt: string
}

export interface DigestResponse {
  digest: Digest | null
}

export interface AskResponse {
  answer: string
  query: QueryRequest
  rows: QueryRow[]
}

export interface SessionsParams {
  limit?: number
  sort?: string
  projectPath?: string
  shape?: string
  model?: string
  start?: string
  end?: string
  q?: string
}
