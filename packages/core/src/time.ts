// Turning an INSTANT into a CALENDAR DATE, in one place, with the conversion
// checked rather than trusted.
//
// This lived twice — `apps/api/src/common/dates.ts` and `apps/web/src/api/range.ts`
// — with identical bodies and no assertion in either. The lesson that put it
// here is from ~/Projects/alphadidactic's timezone postmortem, whose pipeline
// had passing parity checks to fourteen decimal places and still shipped a
// four-hour shift: "none of them tested THE BOUNDARY BETWEEN the flow data and
// the price data … the bug lived in the gap between them." Every timezone
// defect found in this repo lived in a gap of exactly that kind — browser
// against API, MCP against REST, connector against API. Two copies of this
// function is a gap; one is not.
//
// The guard is the technique from that project's `cursor_engine`, which checks
// on EVERY row that a UTC timestamp converted to the local zone lands on the
// calendar day it was asked for, and RAISES rather than warning. A wrong date
// is a plausible date: nothing downstream can notice it, so the check has to
// happen at the moment the conversion is made.

/** Thrown when a calendar date does not contain the instant it came from. In
 *  practice this means the zone is not what the caller thinks it is, or the
 *  formatter did not produce ISO — either way the date is unusable and every
 *  number bucketed by it would be silently wrong. */
export class CalendarDateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalendarDateError";
  }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Formatters, cached by zone.
 *
 *  Constructing an `Intl.DateTimeFormat` is the expensive part of using one —
 *  it resolves locale data — and `startOfCalendarDay` builds one on EVERY step
 *  of its ~30-iteration binary search. So a single date conversion was paying
 *  for thirty locale resolutions.
 *
 *  Found by CI rather than by profiling: the containment sweep took 1.3s here
 *  and timed out at vitest's 5s default on a 2-vCPU runner. The honest fix was
 *  the cost, not the timeout — this path runs on every query that buckets by
 *  day, so the sweep was reporting a real inefficiency and not a slow test.
 *
 *  The key set is bounded by the tzdata zone list (~600), and every zone
 *  reaching here has already passed `isValidTimezone`, so this cannot grow on
 *  arbitrary input. */
const FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const formatter = (key: string, build: () => Intl.DateTimeFormat): Intl.DateTimeFormat => {
  let cached = FORMATTERS.get(key);
  if (cached === undefined) {
    cached = build();
    FORMATTERS.set(key, cached);
  }
  return cached;
};

/** The wall-clock parts of `instant` in `timeZone`, as an epoch-ms value read
 *  AS IF those parts were UTC. Subtracting the real instant gives the zone's
 *  offset at that moment — the standard trick, and the only way to do this
 *  without a timezone library (core has zero runtime deps by rule).
 *
 *  `hourCycle: "h23"` because `hour12: false` can render midnight as hour 24
 *  in some engines, which would push the reconstructed day forward by one. */
function wallClockAsUtcMs(timeZone: string, instant: Date): number {
  const parts = formatter(
    `wall:${timeZone}`,
    () =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
  ).formatToParts(instant);
  const at = (type: string): number => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(at("year"), at("month") - 1, at("day"), at("hour"), at("minute"), at("second"));
}

/** The zone's UTC offset in ms at `instant` (positive east of Greenwich). */
export function zoneOffsetMs(timeZone: string, instant: Date): number {
  return wallClockAsUtcMs(timeZone, instant) - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The calendar date of `instant` in `timeZone`, unchecked. The guard in
 *  `calendarDateIn` is built on top of this; using the guarded version here
 *  would recurse. */
function rawDate(timeZone: string, instant: Date): string {
  return formatter(
    `date:${timeZone}`,
    () =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }),
  ).format(instant);
}

/**
 * The instant at which `date` begins in `timeZone` — the first instant that
 * belongs to that calendar day.
 *
 * Binary search, not offset arithmetic. The obvious approach (guess UTC
 * midnight, correct by the offset there, correct again) is wrong for zones that
 * shift AT midnight: on 2026-09-06 America/Santiago jumps 00:00 → 01:00, so
 * local midnight never happens and two passes converge onto 03:00Z, which is
 * still the 5th locally. The day then appears to end an hour early and any
 * instant in the gap belongs to no day at all. Found by the sweep in
 * `time.test.ts`, not by reasoning.
 *
 * Searching sidesteps the whole question: `YYYY-MM-DD` sorts chronologically,
 * so the boundary is simply the least instant whose date is not before `date`.
 * That definition is correct for gaps, for repeated hours, for the 30-minute
 * shift in Australia/Lord_Howe, and for historical zone changes alike.
 *
 * Bounds: UTC offsets span -12h…+14h, so the boundary lies within ±15h of UTC
 * midnight. O(log n) — ~27 formatter calls to millisecond precision.
 */
export function startOfCalendarDay(date: string, timeZone: string): Date {
  if (!ISO_DATE.test(date)) throw new CalendarDateError(`'${date}' is not a YYYY-MM-DD date.`);
  const utcMidnight = Date.parse(`${date}T00:00:00Z`);
  const window = 15 * 3_600_000;
  let low = utcMidnight - window; // certainly before the day starts
  let high = utcMidnight + window; // certainly on or after it
  if (rawDate(timeZone, new Date(low)) >= date || rawDate(timeZone, new Date(high)) < date)
    throw new CalendarDateError(
      `Could not bracket the start of ${date} in '${timeZone}' — offset outside ±15h.`,
    );
  while (high - low > 1) {
    const mid = low + Math.floor((high - low) / 2);
    if (rawDate(timeZone, new Date(mid)) < date) low = mid;
    else high = mid;
  }
  return new Date(high);
}

/**
 * The calendar date `instant` falls on in `timeZone`, as `YYYY-MM-DD`.
 *
 * `en-CA`'s short date IS ISO 8601, which is why every copy of this in the repo
 * was written that way. What is new is that the conversion is checked rather
 * than trusted — cheaply here (shape, and a second derivation that must agree),
 * and exhaustively in `time.test.ts`, which sweeps every hour of a DST weekend
 * across nine zones and asserts the returned day actually contains the instant.
 * A wrong date is a plausible date, so it has to be caught where it is made.
 */
export function calendarDateIn(timeZone: string, instant: Date = new Date()): string {
  if (Number.isNaN(instant.getTime()))
    throw new CalendarDateError("Cannot take the calendar date of an invalid Date.");

  const date = rawDate(timeZone, instant);

  // A formatter that returned something other than ISO would otherwise flow
  // onward as a date string nothing can parse but everything will compare.
  if (!ISO_DATE.test(date))
    throw new CalendarDateError(
      `Formatting an instant in '${timeZone}' produced '${date}', which is not YYYY-MM-DD.`,
    );

  // Cross-derivation, not a boundary search: the same conversion done a second
  // way, through formatToParts and Date.UTC rather than format(). One extra
  // formatter call, and it catches the failures that actually happen here — a
  // locale that is not ISO, an engine rendering midnight as hour 24, a
  // mis-assembled part list. The stronger containment property (this date's
  // window must hold this instant) is swept across zones and hours in
  // time.test.ts, where it costs nothing per call.
  const viaParts = new Date(wallClockAsUtcMs(timeZone, instant)).toISOString().slice(0, 10);
  if (viaParts !== date)
    throw new CalendarDateError(
      `Two derivations of the calendar date of ${instant.toISOString()} in '${timeZone}' ` +
        `disagree: '${date}' and '${viaParts}'.`,
    );
  return date;
}

/**
 * Shift a calendar date by whole days.
 *
 * Zone-free by construction: UTC frames the arithmetic, it is not a claim about
 * anyone's timezone. A calendar day is a day regardless of how many hours it
 * happened to have, which is exactly why this must NOT go through an instant —
 * adding 24 hours across a DST boundary lands on the same date or skips one.
 */
export function addCalendarDays(date: string, days: number): string {
  if (!ISO_DATE.test(date)) throw new CalendarDateError(`'${date}' is not a YYYY-MM-DD date.`);
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

/** A real IANA zone, or not. `Intl` is the authority Node and every browser
 *  already ship; a bad name throws here rather than deeper in. */
export function isValidTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
