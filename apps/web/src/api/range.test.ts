import { describe, expect, it } from "vitest"
import {
  bucketsIn,
  granularityFor,
  isRangeKey,
  previousWindow,
  todayIn,
  windowFor,
} from "./range"

// A date string, not a Date. windowFor no longer accepts an instant: deciding
// whose calendar "today" belongs to is the caller's job, and this suite used to
// pass a locally-constructed Date that round-tripped through the browser's zone
// on both ends — so it passed identically in UTC+13 and UTC-8 while the app was
// silently asking the server for the wrong days.
const AUG_12 = "2026-08-12"

describe("windowFor", () => {
  it("counts the window inclusively, ending today", () => {
    expect(windowFor("7d", AUG_12)).toEqual({ start: "2026-08-06", end: "2026-08-12" })
    expect(windowFor("30d", AUG_12)).toEqual({ start: "2026-07-14", end: "2026-08-12" })
  })

  it("starts All at the earliest session", () => {
    expect(windowFor("all", AUG_12, "2025-11-03").start).toBe("2025-11-03")
  })

  it("crosses month and year boundaries by real date math", () => {
    expect(windowFor("7d", "2026-01-03")).toEqual({
      start: "2025-12-28",
      end: "2026-01-03",
    })
  })
})

describe("previousWindow", () => {
  // 01-domain.md's worked example ends the previous window on 2026-07-13 but
  // starts it on 06-15, which is 29 days against a 30-day range. Equal length
  // is the rule that makes a delta mean anything, so length wins (DECISIONS).
  it("is the equal-length window immediately before", () => {
    const current = windowFor("30d", AUG_12)
    expect(previousWindow("30d", current)).toEqual({ start: "2026-06-14", end: "2026-07-13" })
  })

  it("has no previous period for All", () => {
    expect(previousWindow("all", { start: "2025-01-01", end: "2026-08-12" })).toBeNull()
  })
})

describe("bucketsIn", () => {
  it("lists every day in the window", () => {
    const days = bucketsIn({ start: "2026-08-10", end: "2026-08-12" }, "day")
    expect(days).toEqual(["2026-08-10", "2026-08-11", "2026-08-12"])
  })

  it("snaps weeks back to Monday, like date_trunc", () => {
    // 2026-08-12 is a Wednesday; its week bucket is Monday 2026-08-10.
    expect(bucketsIn({ start: "2026-07-29", end: "2026-08-12" }, "week")).toEqual([
      "2026-07-27",
      "2026-08-03",
      "2026-08-10",
    ])
  })

  it("snaps months to the 1st", () => {
    expect(bucketsIn({ start: "2026-06-15", end: "2026-08-02" }, "month")).toEqual([
      "2026-06-01",
      "2026-07-01",
      "2026-08-01",
    ])
  })

  it("returns the single bucket a same-day window falls in", () => {
    expect(bucketsIn({ start: "2026-08-12", end: "2026-08-12" }, "week")).toEqual(["2026-08-10"])
  })
})

describe("range keys", () => {
  it("accepts only the four documented values", () => {
    expect(isRangeKey("30d")).toBe(true)
    expect(isRangeKey("14d")).toBe(false)
    expect(isRangeKey(null)).toBe(false)
  })

  it("buckets short ranges by day and long ones by week", () => {
    expect(granularityFor("7d")).toBe("day")
    expect(granularityFor("30d")).toBe("day")
    expect(granularityFor("90d")).toBe("week")
    expect(granularityFor("all")).toBe("week")
  })
})

describe("todayIn — the only place an instant becomes a date", () => {
  // The bug this whole file was reorganised around: the browser used to read
  // `new Date()` through getFullYear/getMonth/getDate and send the result to an
  // API that interprets dates in ITS zone. With the API on UTC and a reader in
  // New York, every evening after 20:00 local fell outside the window and four
  // hours a day were invisible. These cases are the same instant seen from
  // three calendars, so a regression cannot hide behind the runner's zone.
  const evening = new Date("2026-08-14T01:30:00Z") // 21:30 Aug 13 in New York

  it("reads one instant as different days in different zones", () => {
    expect(todayIn("UTC", evening)).toBe("2026-08-14")
    expect(todayIn("America/New_York", evening)).toBe("2026-08-13")
    expect(todayIn("Asia/Tokyo", evening)).toBe("2026-08-14")
  })

  it("gives the server's day, not the runner's, whatever TZ the suite runs in", () => {
    // The assertion the old suite could not make: it never modelled two zones,
    // so it passed in every timezone without proving anything about either.
    const serverDay = todayIn("UTC", evening)
    const browserDay = todayIn("America/New_York", evening)
    expect(serverDay).not.toBe(browserDay)
    // A window built for the server ends on the SERVER's day — the evening's
    // sessions are inside it rather than a day in the future.
    expect(windowFor("7d", serverDay).end).toBe("2026-08-14")
  })

  it("handles a zone whose offset is not a whole hour", () => {
    // Kathmandu is UTC+05:45. Anything doing offset arithmetic in whole hours
    // gets this wrong; Intl does not.
    expect(todayIn("Asia/Kathmandu", new Date("2026-08-13T18:20:00Z"))).toBe("2026-08-14")
  })
})

describe("date arithmetic is zone-free", () => {
  it("crosses a DST boundary without losing or repeating a day", () => {
    // 2026-03-08 is the US spring-forward. These are date strings, so the
    // arithmetic must not care — a Date-based implementation reading local
    // parts can skip or duplicate the transition day.
    expect(bucketsIn({ start: "2026-03-07", end: "2026-03-09" }, "day")).toEqual([
      "2026-03-07",
      "2026-03-08",
      "2026-03-09",
    ])
  })

  it("steps December into January", () => {
    expect(bucketsIn({ start: "2026-11-15", end: "2027-01-02" }, "month")).toEqual([
      "2026-11-01",
      "2026-12-01",
      "2027-01-01",
    ])
  })
})
