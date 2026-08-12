// Complexity: mergeIntervals / coverage O(n log n) from the sort; the sweep
// itself is O(n). Focus-time semantics: touching endpoints merge (back-to-
// back tool activity is one continuous block), overlap is never counted twice.
import { describe, expect, it } from "vitest";
import { coverage, mergeIntervals, type Interval } from "../alg/intervals.ts";

describe("mergeIntervals", () => {
  it("empty input → [] (not [0,0])", () => {
    expect(mergeIntervals([])).toEqual([]);
  });

  it("merges overlapping intervals", () => {
    expect(mergeIntervals([[1, 5], [3, 8]])).toEqual([[1, 8]]);
  });

  it("touching endpoints merge", () => {
    expect(mergeIntervals([[1, 2], [2, 3]])).toEqual([[1, 3]]);
  });

  it("contained intervals collapse into the container", () => {
    expect(mergeIntervals([[1, 10], [3, 4], [5, 6]])).toEqual([[1, 10]]);
  });

  it("disjoint intervals stay separate and sorted", () => {
    expect(mergeIntervals([[8, 9], [1, 2], [4, 5]])).toEqual([[1, 2], [4, 5], [8, 9]]);
  });

  it("does not mutate its input", () => {
    const input: Interval[] = [[3, 4], [1, 2]];
    mergeIntervals(input);
    expect(input).toEqual([[3, 4], [1, 2]]);
  });
});

describe("coverage", () => {
  it("sums merged lengths — parallel work counted once", () => {
    // two tools running in parallel over the same window: 10, not 20
    expect(coverage([[0, 10], [0, 10]])).toBe(10);
  });

  it("handles the focus-time shape: overlapping + disjoint", () => {
    expect(coverage([[0, 30], [20, 60], [100, 130]])).toBe(90);
  });

  it("zero-length intervals contribute nothing", () => {
    expect(coverage([[5, 5]])).toBe(0);
  });
});
