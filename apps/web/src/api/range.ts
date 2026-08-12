// The global time range (04-web-app.md): a `?range=` URL param resolved into
// the inclusive YYYY-MM-DD window /query wants, plus the matching previous
// window for delta chips. Dates are local — the API reports its timezone in
// annotations.timezone and both run on the same machine.
import type { Granularity } from "./types"

export const RANGE_KEYS = ["7d", "30d", "90d", "all"] as const
export type RangeKey = (typeof RANGE_KEYS)[number]
export const DEFAULT_RANGE: RangeKey = "30d"

const DAYS: Record<Exclude<RangeKey, "all">, number> = { "7d": 7, "30d": 30, "90d": 90 }

export interface DateWindow {
  start: string
  end: string
}

export function isRangeKey(value: string | null): value is RangeKey {
  return value !== null && (RANGE_KEYS as readonly string[]).includes(value)
}

export function toDateString(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number)
  return toDateString(new Date(y, m - 1, d + days))
}

/** Inclusive window ending today. "all" starts at the earliest session date. */
export function windowFor(range: RangeKey, today: Date, earliest?: string): DateWindow {
  const end = toDateString(today)
  if (range === "all") return { start: earliest ?? addDays(end, -365), end }
  return { start: addDays(end, -(DAYS[range] - 1)), end }
}

/** The equal-length window immediately before `w`; null when it can't exist. */
export function previousWindow(range: RangeKey, w: DateWindow): DateWindow | null {
  if (range === "all") return null
  const length = DAYS[range]
  return { start: addDays(w.start, -length), end: addDays(w.start, -1) }
}

/** Day buckets stay readable up to ~30 points; longer ranges roll up to weeks.
 *  Never "hour": that granularity exists for the fixed-window focus heatmap,
 *  which builds its own grid rather than calling bucketsIn. */
export function granularityFor(range: RangeKey): Exclude<Granularity, "hour"> {
  return range === "7d" || range === "30d" ? "day" : "week"
}

/**
 * Every bucket label the API can return for a window, so charts can zero-fill
 * the gaps (03-api.md omits empty group×bucket rows). Mirrors Postgres
 * `date_trunc`: weeks start Monday, months on the 1st.
 */
export function bucketsIn(w: DateWindow, granularity: Exclude<Granularity, "hour">): string[] {
  const buckets: string[] = []
  let cursor = truncate(w.start, granularity)
  const last = truncate(w.end, granularity)
  // Bounded by the window: at most ~366 day-buckets for the All range.
  while (cursor <= last) {
    buckets.push(cursor)
    cursor = stepFrom(cursor, granularity)
  }
  return buckets
}

function truncate(date: string, granularity: Exclude<Granularity, "hour">): string {
  if (granularity === "day") return date
  const [y, m, d] = date.split("-").map(Number)
  if (granularity === "month") return toDateString(new Date(y, m - 1, 1))
  const local = new Date(y, m - 1, d)
  const weekday = (local.getDay() + 6) % 7 // Monday = 0
  return toDateString(new Date(y, m - 1, d - weekday))
}

function stepFrom(date: string, granularity: Exclude<Granularity, "hour">): string {
  if (granularity === "day") return addDays(date, 1)
  if (granularity === "week") return addDays(date, 7)
  const [y, m] = date.split("-").map(Number)
  return toDateString(new Date(y, m, 1))
}

export function rangeLabel(range: RangeKey): string {
  return range === "all" ? "All" : range
}
