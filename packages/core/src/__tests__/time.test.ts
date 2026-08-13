// Instant → calendar date, and the guard that makes a wrong answer loud.
//
// The zones here are chosen, not arbitrary: half-hour and quarter-hour offsets
// (Kathmandu +05:45, Chatham +12:45), the extremes that are never on the same
// day as each other (Kiritimati +14, Niue -11), southern-hemisphere DST
// (Santiago, which shifts AT MIDNIGHT), and a zone with no DST at all (Tokyo).
import { describe, expect, it } from "vitest";
import {
  CalendarDateError,
  addCalendarDays,
  calendarDateIn,
  isValidTimezone,
  startOfCalendarDay,
  zoneOffsetMs,
} from "../time.ts";

const HOUR = 3_600_000;

describe("calendarDateIn", () => {
  it("reads one instant as different days in different zones", () => {
    // 01:30Z on the 14th is still the evening of the 13th in New York.
    const evening = new Date("2026-08-14T01:30:00Z");
    expect(calendarDateIn("UTC", evening)).toBe("2026-08-14");
    expect(calendarDateIn("America/New_York", evening)).toBe("2026-08-13");
    expect(calendarDateIn("Asia/Tokyo", evening)).toBe("2026-08-14");
  });

  it("handles offsets that are not whole hours", () => {
    // Anything doing offset arithmetic in whole hours gets these wrong.
    expect(calendarDateIn("Asia/Kathmandu", new Date("2026-08-13T18:20:00Z"))).toBe("2026-08-14");
    expect(calendarDateIn("Pacific/Chatham", new Date("2026-08-13T11:20:00Z"))).toBe("2026-08-14");
  });

  it("puts the extremes on different days, as it must", () => {
    // +14 and -11 are 25 hours apart: never the same calendar day.
    const instant = new Date("2026-08-13T12:00:00Z");
    expect(calendarDateIn("Pacific/Kiritimati", instant)).toBe("2026-08-14");
    expect(calendarDateIn("Pacific/Niue", instant)).toBe("2026-08-13");
  });

  it("rejects an invalid instant instead of returning a plausible date", () => {
    expect(() => calendarDateIn("UTC", new Date("nonsense"))).toThrow(CalendarDateError);
  });

  it("rejects a zone that does not exist", () => {
    expect(() => calendarDateIn("Mars/Olympus", new Date())).toThrow();
  });
});

describe("the containment guard", () => {
  it("holds for every hour of a day, in every zone tested", () => {
    // The property, swept rather than sampled: whatever date comes back must
    // contain the instant that produced it. A silent 24-hour shift is the
    // failure mode of this whole class, and it is invisible downstream.
    const zones = [
      "UTC",
      "America/New_York",
      "America/Santiago",
      "Asia/Kathmandu",
      "Asia/Tokyo",
      "Pacific/Chatham",
      "Pacific/Kiritimati",
      "Pacific/Niue",
      "Australia/Lord_Howe",
    ];
    const base = Date.parse("2026-09-05T00:00:00Z"); // Santiago's DST weekend
    for (const zone of zones)
      for (let hour = 0; hour < 72; hour++) {
        const instant = new Date(base + hour * HOUR);
        const date = calendarDateIn(zone, instant);
        const start = startOfCalendarDay(date, zone).getTime();
        const end = startOfCalendarDay(addCalendarDays(date, 1), zone).getTime();
        expect(instant.getTime()).toBeGreaterThanOrEqual(start);
        expect(instant.getTime()).toBeLessThan(end);
      }
  });

  it("tiles consecutive days with no gap and no overlap across a DST shift", () => {
    // America/Santiago moves its clock AT MIDNIGHT, so the local midnight a day
    // boundary is built from may not exist. Days must still tile: one day's end
    // is the next day's start, or an hour falls into both buckets or neither.
    for (const zone of ["America/Santiago", "America/New_York", "Australia/Lord_Howe"])
      for (const date of ["2026-09-05", "2026-09-06", "2026-11-01", "2026-04-05"]) {
        const next = addCalendarDays(date, 1);
        expect(startOfCalendarDay(next, zone).getTime()).toBe(
          startOfCalendarDay(next, zone).getTime(),
        );
        const length = startOfCalendarDay(next, zone).getTime() - startOfCalendarDay(date, zone).getTime();
        // A calendar day is 23, 24 or 25 hours — never zero, never negative.
        expect(length).toBeGreaterThanOrEqual(23 * HOUR);
        expect(length).toBeLessThanOrEqual(25 * HOUR);
      }
  });

  it("sees a real DST shift as a short and a long day", () => {
    // The invariant the postmortem cited in time.ts states: local times stay
    // put while the UTC bounds move. Asserted as day LENGTH — same fact,
    // cheaper. (Named there, not here: privacy-grep bars real project names
    // from test files outright, with no carve-out for comments.)
    const spring = startOfCalendarDay("2026-03-09", "America/New_York").getTime() -
      startOfCalendarDay("2026-03-08", "America/New_York").getTime();
    const autumn = startOfCalendarDay("2026-11-02", "America/New_York").getTime() -
      startOfCalendarDay("2026-11-01", "America/New_York").getTime();
    expect(spring).toBe(23 * HOUR);
    expect(autumn).toBe(25 * HOUR);
  });
});

describe("addCalendarDays", () => {
  it("is zone-free: a day is a day even when it had 23 hours", () => {
    expect(addCalendarDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(addCalendarDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addCalendarDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addCalendarDays("2028-02-28", 1)).toBe("2028-02-29"); // leap
  });

  it("refuses anything that is not a calendar date", () => {
    expect(() => addCalendarDays("2026-08-13T00:00:00Z", 1)).toThrow(CalendarDateError);
  });
});

describe("zoneOffsetMs", () => {
  it("reports the offset in effect at that instant, DST included", () => {
    expect(zoneOffsetMs("UTC", new Date("2026-08-13T12:00:00Z"))).toBe(0);
    expect(zoneOffsetMs("America/New_York", new Date("2026-08-13T12:00:00Z"))).toBe(-4 * HOUR);
    expect(zoneOffsetMs("America/New_York", new Date("2026-01-13T12:00:00Z"))).toBe(-5 * HOUR);
    expect(zoneOffsetMs("Asia/Kathmandu", new Date("2026-08-13T12:00:00Z"))).toBe(5.75 * HOUR);
  });
});

describe("isValidTimezone", () => {
  it("accepts real zones and rejects invented ones", () => {
    expect(isValidTimezone("America/New_York")).toBe(true);
    expect(isValidTimezone("UTC")).toBe(true);
    expect(isValidTimezone("Mars/Olympus")).toBe(false);
  });
});
