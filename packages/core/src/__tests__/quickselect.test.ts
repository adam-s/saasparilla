// Complexity: quickselect average O(n), worst O(n²) — accepted because the
// inputs are per-range metric arrays at personal scale and the fixed-LCG
// pivot keeps runs deterministic (a fixed *index* pivot would be trivially
// adversarial; a seeded LCG is not crafted against by accident). percentile
// is two selects + O(n) copy, linear interpolation between closest ranks.
import { describe, expect, it } from "vitest";
import { percentile, quickselect } from "../alg/quickselect.ts";

const mulberry32 = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe("quickselect", () => {
  it("matches a sort-based oracle on 1k seeded random arrays", () => {
    const rand = mulberry32(0xdecaf);
    for (let trial = 0; trial < 1000; trial++) {
      const n = 1 + Math.floor(rand() * 50);
      const xs = Array.from({ length: n }, () => Math.floor(rand() * 40) - 20);
      const k = Math.floor(rand() * n);
      const oracle = [...xs].sort((a, b) => a - b)[k]!;
      expect(quickselect([...xs], k)).toBe(oracle);
    }
  });

  it("single element", () => {
    expect(quickselect([42], 0)).toBe(42);
  });

  it("heavy duplicates (three-way partition)", () => {
    expect(quickselect([7, 7, 7, 7, 7], 2)).toBe(7);
  });

  it("rejects empty input and out-of-range k", () => {
    expect(() => quickselect([], 0)).toThrow(RangeError);
    expect(() => quickselect([1], 1)).toThrow(RangeError);
    expect(() => quickselect([1], -1)).toThrow(RangeError);
  });
});

describe("percentile", () => {
  it("p=0 is min, p=100 is max", () => {
    const xs = [9, 1, 5];
    expect(percentile(xs, 0)).toBe(1);
    expect(percentile(xs, 100)).toBe(9);
  });

  it("interpolates linearly between closest ranks", () => {
    // sorted [10, 20, 30, 40]: rank(50) = 1.5 → 25
    expect(percentile([40, 10, 30, 20], 50)).toBe(25);
    // rank(90) = 2.7 → 30 + 0.7·10 = 37
    expect(percentile([40, 10, 30, 20], 90)).toBeCloseTo(37);
  });

  it("does not mutate the caller's array", () => {
    const xs = [3, 1, 2];
    percentile(xs, 50);
    expect(xs).toEqual([3, 1, 2]);
  });

  it("matches a sort-based oracle on seeded random input", () => {
    const rand = mulberry32(0xbeef);
    for (let trial = 0; trial < 200; trial++) {
      const n = 1 + Math.floor(rand() * 30);
      const xs = Array.from({ length: n }, () => rand() * 100);
      const p = Math.floor(rand() * 101);
      const sorted = [...xs].sort((a, b) => a - b);
      const rank = (p / 100) * (n - 1);
      const lo = Math.floor(rank);
      const hi = Math.ceil(rank);
      const oracle = sorted[lo]! + (rank - lo) * (sorted[hi]! - sorted[lo]!);
      expect(percentile(xs, p)).toBeCloseTo(oracle, 9);
    }
  });

  it("rejects empty input and out-of-range p", () => {
    expect(() => percentile([], 50)).toThrow(RangeError);
    expect(() => percentile([1], -1)).toThrow(RangeError);
    expect(() => percentile([1], 101)).toThrow(RangeError);
  });

  it("rejects NaN/Infinity p (both range comparisons are false for NaN)", () => {
    expect(() => percentile([1, 2, 3], Number.NaN)).toThrow(RangeError);
    expect(() => percentile([1, 2, 3], Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
