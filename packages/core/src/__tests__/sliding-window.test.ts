// Complexity: hit O(1); count O(1) in the input (it sums a fixed-size ring).
// O(buckets) space. The documented imprecision: the oldest bucket counts in
// full even when partly outside the window, so count() may OVER-count by up
// to one bucket's worth — NEVER under-count. The never-under-count half is
// the load-bearing one (it is what makes the rate limiter safe), so it gets
// a randomized oracle test, not just examples. All tests drive a fake clock.
import { describe, expect, it } from "vitest";
import { SlidingWindowCounter } from "../alg/sliding-window.ts";

const mulberry32 = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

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

  it("bucket slots are reused once the ring fully rotates", () => {
    const c = new SlidingWindowCounter(10_000, 10); // 11 slots, 1s buckets
    c.hit(500); // epoch 0 → slot 0
    c.hit(11_500); // epoch 11 → slot 0 again, a full rotation later
    // the epoch-0 hit is long outside the window; its slot was reset, not summed
    expect(c.count(11_600)).toBe(1);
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

  it("never under-counts: the 100/min rate-limiter case", () => {
    // regression: a ring of exactly `buckets` slots aliased the oldest bucket
    // onto the current epoch and wiped it, letting ~2× the limit through.
    const c = new SlidingWindowCounter(60_000, 60);
    for (let i = 0; i < 100; i++) c.hit(900 + i);
    c.hit(60_500);
    expect(c.count(60_500)).toBe(101);
  });

  it("never under-counts: oracle over seeded random hit traces", () => {
    const rand = mulberry32(0x51de);
    for (let trial = 0; trial < 300; trial++) {
      const buckets = 1 + Math.floor(rand() * 12);
      const windowMs = buckets * (1 + Math.floor(rand() * 50));
      const c = new SlidingWindowCounter(windowMs, buckets);
      const hits: number[] = [];
      let t = 0;
      for (let i = 0; i < 40; i++) {
        t += Math.floor(rand() * windowMs);
        c.hit(t);
        hits.push(t);
        // oracle: hits strictly inside the exact window (lower bound)
        const exact = hits.filter((h) => h > t - windowMs).length;
        const reported = c.count(t);
        expect(reported).toBeGreaterThanOrEqual(exact);
        // and bounded above by the window plus one extra bucket of slop
        const generous = hits.filter((h) => h > t - windowMs - windowMs / buckets).length;
        expect(reported).toBeLessThanOrEqual(generous);
      }
    }
  });

  it("rejects nonsense construction", () => {
    expect(() => new SlidingWindowCounter(5, 10)).toThrow(RangeError);
    expect(() => new SlidingWindowCounter(1000, 0)).toThrow(RangeError);
  });
});
