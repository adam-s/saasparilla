// formatValue decides what a number LOOKS like on the board, which is the
// difference between a row that reads and a row that contradicts itself.
import { describe, expect, it } from "vitest"
import { formatValue } from "./format"

describe("formatValue", () => {
  describe("ratio", () => {
    it("never rounds a nonzero rate down to a flat 0%", () => {
      // The board rendered "target 0% · current 0% · FAIL" on this exact
      // value: 3 decimals of a percent cannot show 4e-7, and a row whose
      // measured value visibly equals its target while being marked FAIL is
      // unreadable. Below what the format can show, say so.
      expect(formatValue(3.974974286705852e-7, "ratio")).toBe("<0.001%")
      expect(formatValue(1e-9, "ratio")).toBe("<0.001%")
    })

    it("still prints an exact zero as 0%", () => {
      // A clean window is a real measurement, not an unrepresentable one.
      expect(formatValue(0, "ratio")).toBe("0%")
    })

    it("prints values the format can represent", () => {
      expect(formatValue(0.00001, "ratio")).toBe("0.001%")
      expect(formatValue(0.005, "ratio")).toBe("0.5%")
      expect(formatValue(0.5, "ratio")).toBe("50%")
      expect(formatValue(1, "ratio")).toBe("100%")
    })

    it("says nothing rather than 0% when there is no measurement", () => {
      expect(formatValue(null, "ratio")).toBe("–")
      expect(formatValue(Number.NaN, "ratio")).toBe("–")
    })
  })

  it("switches seconds to ms below one second", () => {
    expect(formatValue(0.0098, "seconds")).toBe("9.8 ms")
    expect(formatValue(2.5, "seconds")).toBe("2.5 s")
  })
})
