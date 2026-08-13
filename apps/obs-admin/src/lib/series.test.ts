import { describe, expect, it } from "vitest"
import { sparklineValues, statusFor, toRows } from "./series"
import type { Series } from "@/prom/client"
import type { TileSpec } from "@/prom/queries"

const tile = (warn?: number, breach?: number): TileSpec => ({
  id: "t",
  label: "T",
  query: "q",
  unit: "seconds",
  warn,
  breach,
  help: "",
})

const series = (points: [number, number][], labels: Record<string, string> = {}): Series => ({
  labels,
  points,
})

describe("statusFor", () => {
  it("reports nodata for null and NaN — never ok with a zero", () => {
    expect(statusFor(null, tile(1, 2))).toBe("nodata")
    expect(statusFor(Number.NaN, tile(1, 2))).toBe("nodata")
  })

  it("escalates warn then breach on the thresholds", () => {
    expect(statusFor(0.5, tile(1, 2))).toBe("ok")
    expect(statusFor(1.5, tile(1, 2))).toBe("warn")
    expect(statusFor(2.5, tile(1, 2))).toBe("breach")
  })

  it("treats a zero threshold as 'anything above zero is a breach'", () => {
    // api.error_rate_5xx is 0: exactly zero passes, a whisker over does not
    expect(statusFor(0, tile(0, 0))).toBe("ok")
    expect(statusFor(0.0001, tile(0, 0))).toBe("breach")
  })

  it("is ok when the tile declares no thresholds at all", () => {
    expect(statusFor(9999, tile())).toBe("ok")
  })
})

describe("sparklineValues", () => {
  it("sums series per timestamp and orders oldest first", () => {
    expect(
      sparklineValues([
        series([
          [2, 5],
          [1, 3],
        ]),
        series([[1, 4]]),
      ])
    ).toEqual([7, 5])
  })

  it("drops NaN points rather than charting a gap as zero", () => {
    expect(
      sparklineValues([
        series([
          [1, Number.NaN],
          [2, 4],
        ]),
      ])
    ).toEqual([4])
  })

  it("is empty for no series", () => {
    expect(sparklineValues([])).toEqual([])
  })
})

describe("toRows", () => {
  const specs = [
    { key: "a", label: "waiting", query: "qa" },
    { key: "b", label: "active", query: "qb" },
  ]

  it("merges expressions into one row per timestamp", () => {
    const { rows, names } = toRows([[series([[1, 10]])], [series([[1, 2]])]], specs)
    expect(names).toEqual(["waiting", "active"])
    expect(rows).toEqual([{ t: 1, waiting: 10, active: 2 }])
  })

  it("names one drawn series per label value when splitting", () => {
    const { names } = toRows(
      [
        [
          series([[1, 1]], { queue: "ingest" }),
          series([[1, 2]], { queue: "digest" }),
        ],
        [],
      ],
      specs,
      "queue"
    )
    expect(names).toEqual(["ingest waiting", "digest waiting"])
  })

  it("falls back to the plain label when the split label is absent", () => {
    const { names } = toRows([[series([[1, 1]])], []], specs, "queue")
    expect(names).toEqual(["waiting"])
  })

  it("sorts rows by time even when Prometheus returns them out of order", () => {
    const { rows } = toRows(
      [
        [
          series([
            [5, 1],
            [2, 2],
          ]),
        ],
      ],
      specs
    )
    expect(rows.map((row) => row.t)).toEqual([2, 5])
  })
})
