import { describe, expect, it } from "vitest";
import { redisConnectionOptions } from "./redis.ts";

describe("redisConnectionOptions", () => {
  it("keeps the logical database from the URL path", () => {
    // the whole reason this function exists: BullMQ silently used db 0 and a
    // test suite's jobs landed in the dev queue
    expect(redisConnectionOptions("redis://localhost:6381/13")).toEqual({
      host: "localhost",
      port: 6381,
      db: 13,
      maxRetriesPerRequest: null,
    });
  });

  it("defaults to db 0 and port 6379 when the URL omits them", () => {
    expect(redisConnectionOptions("redis://cache")).toEqual({
      host: "cache",
      port: 6379,
      db: 0,
      maxRetriesPerRequest: null,
    });
  });

  it("treats a non-numeric path as db 0 rather than NaN", () => {
    expect(redisConnectionOptions("redis://localhost:6379/main").db).toBe(0);
  });
});
