import { describe, expect, it } from "vitest";
import { canonicalJson } from "./canonical-json.ts";

describe("canonicalJson", () => {
  it("sorts keys at every depth", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } })).toBe(
      '{"a":{"c":[3,{"e":5,"f":4}],"d":2},"b":1}',
    );
  });

  it("gives key-order-only variants the same string", () => {
    const one = { metrics: ["a"], limit: 50, groupBy: null };
    const other = { groupBy: null, limit: 50, metrics: ["a"] };
    expect(canonicalJson(one)).toBe(canonicalJson(other));
  });

  it("keeps array order — it is meaningful in a query", () => {
    expect(canonicalJson(["b", "a"])).toBe('["b","a"]');
    expect(canonicalJson(["b", "a"])).not.toBe(canonicalJson(["a", "b"]));
  });

  it("drops undefined members but keeps null", () => {
    expect(canonicalJson({ a: undefined, b: null })).toBe('{"b":null}');
  });

  it("handles scalars and empty containers", () => {
    expect(canonicalJson(null)).toBe("null");
    expect(canonicalJson(7)).toBe("7");
    expect(canonicalJson("x")).toBe('"x"');
    expect(canonicalJson({})).toBe("{}");
    expect(canonicalJson([])).toBe("[]");
  });
});
