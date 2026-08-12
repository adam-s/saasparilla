// M0 placeholder — replaced by real per-module suites in M1.
import { describe, expect, it } from "vitest";
import { CORE_VERSION } from "../index.ts";

describe("core package wiring", () => {
  it("exports and runs under vitest", () => {
    expect(CORE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
