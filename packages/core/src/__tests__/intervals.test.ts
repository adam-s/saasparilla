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

describe("property vs. an independent oracle", () => {
  const mulberry32 = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Oracle: mark every unit cell covered by any interval and count the marks.
  // Deliberately a different algorithm from the sweep under test.
  const cellOracle = (ivs: Interval[]): number => {
    const covered = new Set<number>();
    for (const [start, end] of ivs) for (let x = start; x < end; x++) covered.add(x);
    return covered.size;
  };

  it("coverage matches the cell oracle on seeded random input, negatives included", () => {
    const rand = mulberry32(0x1e7a);
    for (let trial = 0; trial < 500; trial++) {
      const n = Math.floor(rand() * 12);
      const ivs: Interval[] = Array.from({ length: n }, () => {
        const start = Math.floor(rand() * 60) - 30; // spans negative coordinates
        const len = Math.floor(rand() * 8); // zero-length intervals included
        return [start, start + len];
      });
      expect(coverage(ivs)).toBe(cellOracle(ivs));
    }
  });

  it("merged output is sorted, disjoint, and non-touching", () => {
    const rand = mulberry32(0xf00d);
    for (let trial = 0; trial < 500; trial++) {
      const n = Math.floor(rand() * 12);
      const ivs: Interval[] = Array.from({ length: n }, () => {
        const start = Math.floor(rand() * 40) - 20;
        return [start, start + Math.floor(rand() * 6)];
      });
      const merged = mergeIntervals(ivs);
      for (let i = 1; i < merged.length; i++) {
        // strictly after the previous end: touching intervals must have merged
        expect(merged[i]![0]).toBeGreaterThan(merged[i - 1]![1]);
      }
      // every input point is still covered by exactly one merged interval
      for (const [start, end] of ivs) {
        for (let x = start; x < end; x++) {
          expect(merged.filter(([s, e]) => x >= s && x < e)).toHaveLength(1);
        }
      }
    }
  });

  it("handles equal coordinates and fully-duplicated intervals", () => {
    expect(mergeIntervals([[5, 5], [5, 5]])).toEqual([[5, 5]]);
    expect(coverage([[3, 7], [3, 7], [3, 7]])).toBe(4);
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
