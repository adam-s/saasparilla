// Date helpers for endpoints whose ranges default to "the last 30 days".
// Everything the API accepts and returns as a date is a calendar date in the
// server timezone (01-domain.md §Time semantics), never an instant.

import { addCalendarDays, calendarDateIn } from "core";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A real calendar date, not merely a date-shaped string. `Date.parse` is NOT
 * enough: V8 falls back to a lenient parser for out-of-range ISO dates, so
 * `2026-02-30` parses happily (to March 2) and then reaches Postgres, which
 * raises "date/time field value out of range" — a client input turning into a
 * 500. The round-trip is what rejects the overflow. Known false negative:
 * years 0000–0099 are rejected too (Date.UTC maps year 26 to 1926) — a 400
 * on a range no data can occupy, accepted.
 */
export function isDateString(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/** ISO-8601 UTC with `Z`, seconds precision — the format 03-api.md returns. */
export function iso(value: Date | null | undefined): string | null {
  return value === null || value === undefined ? null : `${value.toISOString().slice(0, 19)}Z`;
}

/** Today as YYYY-MM-DD in `tz`.
 *
 *  Delegates to core so the API and the web app run the SAME conversion, with
 *  the same guard. Two copies of this existed, byte-identical and unchecked,
 *  which is precisely the gap every timezone defect in this repo lived in. */
export function todayIn(tz: string, now: Date = new Date()): string {
  return calendarDateIn(tz, now);
}

/** `days` before the given calendar date, as YYYY-MM-DD. */
export function daysBefore(date: string, days: number): string {
  return addCalendarDays(date, -days);
}

/** The default window used by every endpoint that does not require a range. */
export function defaultRange(tz: string): { start: string; end: string } {
  const end = todayIn(tz);
  return { start: daysBefore(end, 29), end }; // 30 days inclusive
}
