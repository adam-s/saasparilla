// Complexity: hit/count O(1) amortized (count scans the fixed bucket array —
// constant per construction), O(buckets) space. The documented imprecision:
// the oldest bucket counts in full even when partly outside the window, so
// count() may OVER-count by up to one bucket's worth — never under-count.
// All tests drive a fake clock; nothing sleeps.
import { describe, expect, it } from "vitest";
import { SlidingWindowCounter } from "../alg/sliding-window.ts";

describe("SlidingWindowCounter", () => {
  it("counts hits within the window", () => {
    const c = new SlidingWindowCounter(60_000, 60);
    c.hit(1_000);
    c.hit(2_000);
    c.hit(30_000);
    expect(c.count(30_500)).toBe(3);
  });

  it("hits roll out after the window passes", () => {
    const c = new SlidingWindowCounter(60_000, 60);
    c.hit(1_000);
    expect(c.count(59_000)).toBe(1);
    expect(c.count(62_500)).toBe(0);
  });

  it("bucket slots are reused across window rollovers", () => {
    const c = new SlidingWindowCounter(10_000, 10);
    c.hit(500); // bucket epoch 0
    c.hit(10_500); // same slot, new epoch — must reset, not accumulate
    expect(c.count(10_600)).toBe(1);
  });

  it("demonstrates (not hides) the one-bucket over-count bound", () => {
    const c = new SlidingWindowCounter(10_000, 10); // bucket width 1s
    c.hit(100); // lands in bucket [0, 1000)
    // at t=10_050 the true window is (50, 10_050]: the hit at t=100 is inside.
    expect(c.count(10_050)).toBe(1);
    // at t=10_900 the true window is (900, 10_900]: the hit at t=100 is
    // outside, but its bucket [0,1000) is still the oldest in-range bucket —
    // the documented over-count. One more bucket width and it drops.
    expect(c.count(10_900)).toBe(1); // over-counted, bounded by one bucket
    expect(c.count(11_000)).toBe(0);
  });

  it("rejects nonsense construction", () => {
    expect(() => new SlidingWindowCounter(5, 10)).toThrow(RangeError);
    expect(() => new SlidingWindowCounter(1000, 0)).toThrow(RangeError);
  });
});
