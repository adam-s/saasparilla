import { describe, expect, it } from "vitest"
import { bucketsIn, granularityFor, isRangeKey, previousWindow, windowFor } from "./range"

const AUG_12 = new Date(2026, 7, 12)

describe("windowFor", () => {
  it("counts the window inclusively, ending today", () => {
    expect(windowFor("7d", AUG_12)).toEqual({ start: "2026-08-06", end: "2026-08-12" })
    expect(windowFor("30d", AUG_12)).toEqual({ start: "2026-07-14", end: "2026-08-12" })
  })

  it("starts All at the earliest session", () => {
    expect(windowFor("all", AUG_12, "2025-11-03").start).toBe("2025-11-03")
  })

  it("crosses month and year boundaries by real date math", () => {
    expect(windowFor("7d", new Date(2026, 0, 3))).toEqual({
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
