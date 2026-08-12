// Complexity: MinHeap push/pop O(log n); topK O(n log k) time, O(k) space.
// The heap is UNSTABLE: equal elements surface in arbitrary order — topK
// makes no tie-order promise and these tests never assert one.
import { describe, expect, it } from "vitest";
import { MinHeap, topK } from "../alg/heap.ts";

const numAsc = (a: number, b: number) => a - b;

const mulberry32 = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe("MinHeap", () => {
  it("pops in ascending order", () => {
    const heap = new MinHeap(numAsc);
    for (const x of [5, 1, 4, 2, 3]) heap.push(x);
    const out: number[] = [];
    while (heap.size > 0) out.push(heap.pop()!);
    expect(out).toEqual([1, 2, 3, 4, 5]);
  });

  it("handles duplicates", () => {
    const heap = new MinHeap(numAsc);
    for (const x of [2, 2, 1, 2]) heap.push(x);
    expect([heap.pop(), heap.pop(), heap.pop(), heap.pop()]).toEqual([1, 2, 2, 2]);
    expect(heap.pop()).toBeUndefined();
  });

  it("peek does not remove", () => {
    const heap = new MinHeap(numAsc);
    heap.push(7);
    expect(heap.peek()).toBe(7);
    expect(heap.size).toBe(1);
  });
});

describe("topK", () => {
  it("returns the k largest, descending", () => {
    expect(topK([5, 1, 9, 3, 7], 3, numAsc)).toEqual([9, 7, 5]);
  });

  it("k > n returns everything", () => {
    expect(topK([2, 1], 10, numAsc)).toEqual([2, 1]);
  });

  it("k <= 0 returns empty", () => {
    expect(topK([1, 2, 3], 0, numAsc)).toEqual([]);
    expect(topK([1, 2, 3], -1, numAsc)).toEqual([]);
  });

  it("matches a sort-based oracle on seeded random input", () => {
    const rand = mulberry32(0xc0ffee);
    for (let trial = 0; trial < 50; trial++) {
      const xs = Array.from({ length: 200 }, () => Math.floor(rand() * 100));
      const k = 1 + Math.floor(rand() * 20);
      const oracle = [...xs].sort((a, b) => b - a).slice(0, k);
      expect(topK(xs, k, numAsc)).toEqual(oracle);
    }
  });
});
