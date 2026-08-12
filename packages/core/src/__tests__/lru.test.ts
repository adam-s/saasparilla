// Complexity: get/set/evict O(1) — Map lookup + doubly-linked-list splice.
// TTL is lazy: expiry is only discovered (and the entry purged) on get; a
// clock is injected everywhere so no test sleeps.
import { describe, expect, it } from "vitest";
import { LruTtl } from "../alg/lru.ts";

describe("LruTtl", () => {
  it("evicts the least recently used at capacity", () => {
    const cache = new LruTtl<string, number>(2, 1000);
    cache.set("a", 1, 0);
    cache.set("b", 2, 0);
    cache.set("c", 3, 0); // evicts a
    expect(cache.get("a", 1)).toBeUndefined();
    expect(cache.get("b", 1)).toBe(2);
    expect(cache.get("c", 1)).toBe(3);
  });

  it("get refreshes recency; eviction order follows mixed get/set", () => {
    const cache = new LruTtl<string, number>(2, 1000);
    cache.set("a", 1, 0);
    cache.set("b", 2, 0);
    cache.get("a", 1); // a is now most recent
    cache.set("c", 3, 2); // evicts b, not a
    expect(cache.get("a", 3)).toBe(1);
    expect(cache.get("b", 3)).toBeUndefined();
    expect(cache.get("c", 3)).toBe(3);
  });

  it("expired entries miss and are purged", () => {
    const cache = new LruTtl<string, number>(2, 100);
    cache.set("a", 1, 0);
    expect(cache.get("a", 99)).toBe(1);
    expect(cache.get("a", 100)).toBeUndefined(); // now >= expiresAt
    expect(cache.size).toBe(0); // purged, not lingering
  });

  it("overwriting a key updates value and TTL", () => {
    const cache = new LruTtl<string, number>(2, 100);
    cache.set("a", 1, 0);
    cache.set("a", 2, 50);
    expect(cache.get("a", 120)).toBe(2); // fresh TTL from t=50
    expect(cache.size).toBe(1);
  });

  it("capacity 1 behaves", () => {
    const cache = new LruTtl<string, number>(1, 1000);
    cache.set("a", 1, 0);
    cache.set("b", 2, 0);
    expect(cache.get("a", 1)).toBeUndefined();
    expect(cache.get("b", 1)).toBe(2);
  });

  it("rejects capacity < 1", () => {
    expect(() => new LruTtl(0, 100)).toThrow(RangeError);
  });
});
