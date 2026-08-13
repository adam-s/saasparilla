// The Prometheus HTTP API, typed. This app speaks PromQL and nothing else —
// no metrics endpoint of its own, no server component, no SDK (05-obs-admin.md).
//
// Two shapes matter and they are NOT interchangeable:
//   /api/v1/query        → one value per series, "what is it right now"
//   /api/v1/query_range  → a series of values, "what has it been doing"
// Both can legitimately answer with zero series. That is "no data", never 0 —
// a tile that prints 0 for "no traffic" reports a healthy-looking lie.

const BASE = "/prom/api/v1"

export class PromError extends Error {
  readonly unreachable: boolean

  constructor(message: string, unreachable = false) {
    super(message)
    this.name = "PromError"
    this.unreachable = unreachable
  }
}

export interface Series {
  labels: Record<string, string>
  /** [unixSeconds, value]; a single point for instant queries. */
  points: [number, number][]
}

interface PromEnvelope {
  status: string
  error?: string
  data?: {
    resultType?: string
    result?: { metric?: Record<string, string>; value?: [number, string]; values?: [number, string][] }[]
  }
}

/** Prometheus encodes NaN/Inf as strings; Number() gives NaN for both. */
const point = (pair: [number, string]): [number, number] => [pair[0], Number(pair[1])]

async function call(path: string, params: Record<string, string>): Promise<Series[]> {
  const search = new URLSearchParams(params).toString()
  let res: Response
  try {
    res = await fetch(`${BASE}${path}?${search}`)
  } catch {
    throw new PromError("Prometheus is not reachable at :9090.", true)
  }
  // A proxy with nothing behind it answers 502/504 — indistinguishable from
  // "down" for the reader, so it gets the same full-page treatment.
  if (res.status === 502 || res.status === 503 || res.status === 504)
    throw new PromError(`Prometheus is not reachable at :9090 (proxy said ${res.status}).`, true)

  let body: PromEnvelope
  try {
    body = (await res.json()) as PromEnvelope
  } catch {
    throw new PromError(`Prometheus returned a non-JSON body (HTTP ${res.status}).`)
  }
  if (body.status !== "success")
    throw new PromError(body.error ?? `Prometheus rejected the query (HTTP ${res.status}).`)

  return (body.data?.result ?? []).map((entry) => ({
    labels: entry.metric ?? {},
    points: entry.values !== undefined ? entry.values.map(point) : entry.value ? [point(entry.value)] : [],
  }))
}

export const instant = (query: string): Promise<Series[]> => call("/query", { query })

export interface RangeWindow {
  /** Unix seconds. */
  start: number
  end: number
  /** Seconds between samples. */
  step: number
}

export const range = (query: string, window: RangeWindow): Promise<Series[]> =>
  call("/query_range", {
    query,
    start: String(window.start),
    end: String(window.end),
    step: String(window.step),
  })

/** Label values, for the route filter on the latency chart. */
export async function labelValues(label: string): Promise<string[]> {
  let res: Response
  try {
    res = await fetch(`${BASE}/label/${encodeURIComponent(label)}/values`)
  } catch {
    throw new PromError("Prometheus is not reachable at :9090.", true)
  }
  const body = (await res.json()) as { status: string; data?: string[] }
  if (body.status !== "success") throw new PromError(`Prometheus could not list ${label} values.`)
  return body.data ?? []
}

/**
 * The single number a stat tile shows: the sum across series of the last point.
 * @returns null when nothing was returned, or when the value is NaN — dividing
 *   two zero rates is how a hit-ratio tile ends up NaN, and "–" is the honest
 *   render for it.
 */
export function latestValue(series: Series[]): number | null {
  const values = series
    .map((s) => s.points.at(-1)?.[1])
    .filter((v): v is number => v !== undefined && Number.isFinite(v))
  if (values.length === 0) return null
  return values.reduce((total, v) => total + v, 0)
}
