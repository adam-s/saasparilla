import { describe, expect, it } from "vitest";
import { histogramQuantile, type HistogramBucket } from "../alg/histogram-quantile.ts";

/** 10 observations: 4 ≤ 0.1 s, 5 more ≤ 0.5 s, 1 more ≤ 1 s. */
const buckets: HistogramBucket[] = [
  { le: 0.1, count: 4 },
  { le: 0.5, count: 9 },
  { le: 1, count: 10 },
  { le: Infinity, count: 10 },
];

describe("histogramQuantile", () => {
  it("interpolates inside the bucket that crosses the target rank", () => {
    // p50 → target 5; bucket (0.1, 0.5] holds ranks 5..9, so 1/5 of the way in
    expect(histogramQuantile(buckets, 0.5)).toBeCloseTo(0.1 + (1 / 5) * 0.4, 10);
  });

  it("lands on the boundary when the target is exactly a cumulative count", () => {
    expect(histogramQuantile(buckets, 0.4)).toBeCloseTo(0.1, 10);
    expect(histogramQuantile(buckets, 0.9)).toBeCloseTo(0.5, 10);
  });

  it("returns the last finite bound rather than +Inf at the top", () => {
    expect(histogramQuantile(buckets, 1)).toBeCloseTo(1, 10);
    expect(histogramQuantile([{ le: 2, count: 3 }, { le: Infinity, count: 9 }], 0.99)).toBe(2);
  });

  it("interpolates from zero in the first bucket", () => {
    // ranks 0..4 live in (0, 0.1]; p20 → target 2 → 2/4 of the way from 0
    expect(histogramQuantile(buckets, 0.2)).toBeCloseTo(0.05, 10);
  });

  it("says null for an empty histogram — 0 would read as 'very fast'", () => {
    expect(histogramQuantile([], 0.95)).toBeNull();
    expect(histogramQuantile([{ le: 1, count: 0 }, { le: Infinity, count: 0 }], 0.95)).toBeNull();
  });

  it("does not care about the order buckets arrive in", () => {
    const shuffled = [buckets[2]!, buckets[0]!, buckets[3]!, buckets[1]!];
    expect(histogramQuantile(shuffled, 0.5)).toBe(histogramQuantile(buckets, 0.5));
  });

  it("agrees with a sort-based oracle on single-observation buckets", () => {
    // one observation per bucket → the quantile must be that bucket's bound
    const bounds = [0.005, 0.01, 0.025, 0.05, 0.1];
    const cumulative = bounds.map((le, i) => ({ le, count: i + 1 }));
    cumulative.push({ le: Infinity, count: bounds.length });
    for (let i = 0; i < bounds.length; i++) {
      const q = (i + 1) / bounds.length;
      expect(histogramQuantile(cumulative, q)).toBeCloseTo(bounds[i]!, 10);
    }
  });

  it("rejects a quantile outside [0, 1]", () => {
    expect(() => histogramQuantile(buckets, 95)).toThrow(RangeError);
    expect(() => histogramQuantile(buckets, Number.NaN)).toThrow(RangeError);
  });
});
