// The global time range (04-web-app.md): a `?range=` URL param resolved into
// the inclusive YYYY-MM-DD window /query wants, plus the matching previous
// window for delta chips.
//
// These dates are CALENDAR dates in the server's analytics timezone, which
// `GET /metadata/features` publishes. They used to be the browser's: every
// window came from `new Date()` read through `getFullYear/getMonth/getDate`
// and was then interpreted by the API in ITS zone. With the API on TZ=UTC and
// a browser in America/New_York that hid every evening after 20:00 local —
// four hours a day, silently, because the two calendars disagreed about which
// day "today" was.
//
// So the split is now structural rather than remembered: converting an INSTANT
// to a DATE requires a zone (`todayIn`), and everything downstream is arithmetic
// on date STRINGS, which needs no zone at all. Passing a `Date` where a window
// is wanted no longer type-checks.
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

/**
 * Today's calendar date in `timeZone` — the one place an instant becomes a date.
 *
 * `en-CA`'s short date IS ISO 8601, which is why the API's own `todayIn`
 * (apps/api/src/common/dates.ts) is written the same way. Both sides therefore
 * answer "what day is it" with the same algorithm and the same zone.
 */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now)
}

/** Shift a calendar date by whole days. UTC is a neutral frame for the
 *  arithmetic here, never a claim about anyone's zone — the string goes in and
 *  comes back out in the same calendar. Mirrors the API's `daysBefore`. */
export function addDays(date: string, days: number): string {
  const shifted = new Date(`${date}T00:00:00Z`)
  shifted.setUTCDate(shifted.getUTCDate() + days)
  return shifted.toISOString().slice(0, 10)
}

/** Inclusive window ending on `today`. "all" starts at the earliest session's
 *  date. `today` is a date string, not a Date: the caller has already decided
 *  whose calendar it is. */
export function windowFor(range: RangeKey, today: string, earliest?: string): DateWindow {
  if (range === "all") return { start: earliest ?? addDays(today, -365), end: today }
  return { start: addDays(today, -(DAYS[range] - 1)), end: today }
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
  if (granularity === "month") return `${date.slice(0, 7)}-01`
  // getUTCDay because the string was framed in UTC above; Monday = 0.
  const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7
  return addDays(date, -weekday)
}

function stepFrom(date: string, granularity: Exclude<Granularity, "hour">): string {
  if (granularity === "day") return addDays(date, 1)
  if (granularity === "week") return addDays(date, 7)
  const [year, month] = date.split("-").map(Number)
  return month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`
}

export function rangeLabel(range: RangeKey): string {
  return range === "all" ? "All" : range
}
