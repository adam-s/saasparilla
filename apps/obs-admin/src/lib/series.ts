// Pure shaping between Prometheus's answer and what a chart or tile needs.
//
// These live outside the components on purpose: they are the parts with edge
// cases worth testing directly (missing series, NaN, a metric split across
// label values), and a test that has to render a chart to check them would be
// testing Recharts instead.
import type { Series } from "@/prom/client"
import type { PanelSeries, TileSpec } from "@/prom/queries"

export type TileStatus = "ok" | "warn" | "breach" | "nodata"

/** Thresholds read as: over `breach` is red, over `warn` is amber. */
export function statusFor(value: number | null, tile: TileSpec): TileStatus {
  if (value === null || !Number.isFinite(value)) return "nodata"
  if (tile.breach !== undefined && value > tile.breach) return "breach"
  if (tile.warn !== undefined && value > tile.warn) return "warn"
  return "ok"
}

/** Sparkline input: several series are summed per timestamp, oldest first. */
export function sparklineValues(series: Series[]): number[] {
  if (series.length === 0) return []
  const byTime = new Map<number, number>()
  for (const one of series)
    for (const [time, value] of one.points)
      if (Number.isFinite(value)) byTime.set(time, (byTime.get(time) ?? 0) + value)
  return [...byTime.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value)
}

export interface ChartRow {
  t: number
  [key: string]: number
}

const seriesName = (spec: PanelSeries, labels: Record<string, string>, splitBy?: string): string => {
  const value = splitBy === undefined ? undefined : labels[splitBy]
  return value === undefined || value === "" ? spec.label : `${value} ${spec.label}`
}

/**
 * Merges every returned series into one row per timestamp, in the order the
 * expressions were asked for. Timestamps line up across expressions because
 * every range query in a tick shares one start/end/step (state.tsx).
 */
export function toRows(
  results: Series[][],
  specs: PanelSeries[],
  splitBy?: string
): { rows: ChartRow[]; names: string[] } {
  const byTime = new Map<number, ChartRow>()
  const names: string[] = []
  results.forEach((result, index) => {
    const spec = specs[index]
    if (spec === undefined) return
    for (const one of result) {
      const name = seriesName(spec, one.labels, splitBy)
      if (!names.includes(name)) names.push(name)
      for (const [time, value] of one.points) {
        if (!Number.isFinite(value)) continue
        const row = byTime.get(time) ?? { t: time }
        row[name] = value
        byTime.set(time, row)
      }
    }
  })
  return { rows: [...byTime.values()].sort((a, b) => a.t - b.t), names }
}
