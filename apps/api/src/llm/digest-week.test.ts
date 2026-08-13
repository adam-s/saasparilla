// The week arithmetic. Small, and exactly the kind of code that is quietly
// wrong for a year: an off-by-one here means every digest summarizes the wrong
// seven days, and the prose still reads plausibly.
import { describe, expect, it } from "vitest";
import { mondayOf, priorWeek } from "./digest.service.ts";

// mondayOf/priorWeek take a calendar DATE, not an instant: which week a moment
// belongs to depends on the zone, and that choice is made once by the caller
// from the analytics timezone rather than silently in UTC here.
describe("mondayOf", () => {
  it("returns the same day for a Monday", () => {
    expect(mondayOf("2026-08-10")).toBe("2026-08-10");
  });

  it("walks BACK to Monday for every other weekday", () => {
    for (const [day, monday] of [
      ["2026-08-11", "2026-08-10"], // Tue
      ["2026-08-13", "2026-08-10"], // Thu
      ["2026-08-15", "2026-08-10"], // Sat
    ] as const)
      expect(mondayOf(day)).toBe(monday);
  });

  it("treats SUNDAY as the end of the week that began six days earlier", () => {
    // The trap: getUTCDay() is 0 for Sunday, so the naive `day - 1` sends
    // Sunday forward a day and the whole week shifts.
    expect(mondayOf("2026-08-16")).toBe("2026-08-10");
  });

  it("crosses a month and a year boundary", () => {
    expect(mondayOf("2026-09-02")).toBe("2026-08-31");
    expect(mondayOf("2027-01-01")).toBe("2026-12-28");
  });

  it("is stable for the same date whatever time of day produced it", () => {
    // Previously this asserted that two INSTANTS on the same UTC day agreed.
    // The date is now resolved before it gets here, so the property that
    // matters is idempotence.
    expect(mondayOf(mondayOf("2026-08-13"))).toBe("2026-08-10");
  });
});

describe("priorWeek", () => {
  it("is the last COMPLETE week — never the one in progress", () => {
    // Run on Monday 2026-08-10 at 08:00, the cron's own moment: the week that
    // just ended is 08-03…08-09, and today's week has one hour in it.
    expect(priorWeek("2026-08-10")).toEqual({
      start: "2026-08-03",
      end: "2026-08-09",
      previousStart: "2026-07-27",
    });
  });

  it("gives the same answer from any day inside the current week", () => {
    // A manual `pnpm digest` on Thursday must summarize the same week the
    // Monday cron did, not a rolling seven days.
    const thursday = priorWeek("2026-08-13");
    expect(thursday).toEqual(priorWeek("2026-08-10"));
  });

  it("spans exactly 7 days, Monday to Sunday", () => {
    const { start, end } = priorWeek("2026-08-13");
    const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
    expect(days).toBe(6);
    expect(new Date(`${start}T00:00:00Z`).getUTCDay()).toBe(1); // Monday
    expect(new Date(`${end}T00:00:00Z`).getUTCDay()).toBe(0); // Sunday
  });

  it("puts previousStart exactly one week before start, for the delta", () => {
    const { start, previousStart } = priorWeek("2027-01-04");
    expect((Date.parse(start) - Date.parse(previousStart)) / 86_400_000).toBe(7);
    // …across a year boundary, where a naive month/day subtraction breaks.
    expect(start).toBe("2026-12-28");
    expect(previousStart).toBe("2026-12-21");
  });
});
