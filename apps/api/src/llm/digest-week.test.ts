// The week arithmetic. Small, and exactly the kind of code that is quietly
// wrong for a year: an off-by-one here means every digest summarizes the wrong
// seven days, and the prose still reads plausibly.
import { describe, expect, it } from "vitest";
import { mondayOf, priorWeek } from "./digest.service.ts";

const iso = (date: Date) => date.toISOString().slice(0, 10);

describe("mondayOf", () => {
  it("returns the same day for a Monday", () => {
    expect(iso(mondayOf(new Date("2026-08-10T12:00:00Z")))).toBe("2026-08-10");
  });

  it("walks BACK to Monday for every other weekday", () => {
    for (const [day, monday] of [
      ["2026-08-11", "2026-08-10"], // Tue
      ["2026-08-13", "2026-08-10"], // Thu
      ["2026-08-15", "2026-08-10"], // Sat
    ] as const)
      expect(iso(mondayOf(new Date(`${day}T00:00:00Z`)))).toBe(monday);
  });

  it("treats SUNDAY as the end of the week that began six days earlier", () => {
    // The trap: getUTCDay() is 0 for Sunday, so the naive `day - 1` sends
    // Sunday forward a day and the whole week shifts.
    expect(iso(mondayOf(new Date("2026-08-16T23:59:59Z")))).toBe("2026-08-10");
  });

  it("crosses a month and a year boundary", () => {
    expect(iso(mondayOf(new Date("2026-09-02T00:00:00Z")))).toBe("2026-08-31");
    expect(iso(mondayOf(new Date("2027-01-01T00:00:00Z")))).toBe("2026-12-28");
  });

  it("ignores the time of day", () => {
    expect(iso(mondayOf(new Date("2026-08-13T23:59:59.999Z")))).toBe("2026-08-10");
    expect(iso(mondayOf(new Date("2026-08-13T00:00:00.000Z")))).toBe("2026-08-10");
  });
});

describe("priorWeek", () => {
  it("is the last COMPLETE week — never the one in progress", () => {
    // Run on Monday 2026-08-10 at 08:00, the cron's own moment: the week that
    // just ended is 08-03…08-09, and today's week has one hour in it.
    expect(priorWeek(new Date("2026-08-10T08:00:00Z"))).toEqual({
      start: "2026-08-03",
      end: "2026-08-09",
      previousStart: "2026-07-27",
    });
  });

  it("gives the same answer from any day inside the current week", () => {
    // A manual `pnpm digest` on Thursday must summarize the same week the
    // Monday cron did, not a rolling seven days.
    const thursday = priorWeek(new Date("2026-08-13T17:00:00Z"));
    expect(thursday).toEqual(priorWeek(new Date("2026-08-10T08:00:00Z")));
  });

  it("spans exactly 7 days, Monday to Sunday", () => {
    const { start, end } = priorWeek(new Date("2026-08-13T00:00:00Z"));
    const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
    expect(days).toBe(6);
    expect(new Date(`${start}T00:00:00Z`).getUTCDay()).toBe(1); // Monday
    expect(new Date(`${end}T00:00:00Z`).getUTCDay()).toBe(0); // Sunday
  });

  it("puts previousStart exactly one week before start, for the delta", () => {
    const { start, previousStart } = priorWeek(new Date("2027-01-04T09:00:00Z"));
    expect((Date.parse(start) - Date.parse(previousStart)) / 86_400_000).toBe(7);
    // …across a year boundary, where a naive month/day subtraction breaks.
    expect(start).toBe("2026-12-28");
    expect(previousStart).toBe("2026-12-21");
  });
});
