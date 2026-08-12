// Complexity: rollup O(total path segments) — one trie insert per path, one
// post-order visit per node. The load-bearing distinction (Span's deployments
// gotcha): hierarchical counts a node's OWN value + descendants; leaf-only
// sums LEAF descendants only, so an interior node's own value is excluded
// by design and sessions run directly in a parent directory vanish.
import { describe, expect, it } from "vitest";
import { isDescendantPath, rollup } from "../alg/path-tree.ts";

describe("rollup", () => {
  const values = new Map([
    ["Users.demo.Projects", 5], // value on an INTERIOR node
    ["Users.demo.Projects.alpha", 3],
    ["Users.demo.Projects.beta", 2],
    ["Users.demo.Projects.beta.sub", 4],
  ]);

  it("hierarchical: node = own + all descendants", () => {
    const out = rollup(values, "hierarchical");
    expect(out.get("Users")).toBe(14);
    expect(out.get("Users.demo")).toBe(14);
    expect(out.get("Users.demo.Projects")).toBe(14);
    expect(out.get("Users.demo.Projects.alpha")).toBe(3);
    expect(out.get("Users.demo.Projects.beta")).toBe(6);
    expect(out.get("Users.demo.Projects.beta.sub")).toBe(4);
  });

  it("leaf-only: interior own-values are excluded by design", () => {
    const out = rollup(values, "leaf-only");
    // alpha (leaf, 3) + beta.sub (leaf, 4) — beta's own 2 and Projects' own 5 excluded
    expect(out.get("Users.demo.Projects")).toBe(7);
    expect(out.get("Users.demo.Projects.beta")).toBe(4);
    expect(out.get("Users.demo.Projects.alpha")).toBe(3); // a leaf keeps its own
  });

  it("the two modes differ by exactly the interior own-values", () => {
    const h = rollup(values, "hierarchical").get("Users")!;
    const l = rollup(values, "leaf-only").get("Users")!;
    expect(h - l).toBe(5 + 2); // Projects' own 5 + beta's own 2
  });

  it("ancestors implied by paths appear in the result", () => {
    const out = rollup(new Map([["a.b.c", 1]]), "hierarchical");
    expect([...out.keys()].sort()).toEqual(["a", "a.b", "a.b.c"]);
  });

  it("rejects empty paths", () => {
    expect(() => rollup(new Map([["", 1]]), "hierarchical")).toThrow(RangeError);
  });
});

describe("isDescendantPath", () => {
  const root = "Users.demo.Projects.saas";

  it("matches the node itself and anything below it", () => {
    expect(isDescendantPath(root, root)).toBe(true);
    expect(isDescendantPath(`${root}.api`, root)).toBe(true);
    expect(isDescendantPath(`${root}.api.deep`, root)).toBe(true);
  });

  it("stops at the segment boundary — the bug a startsWith would ship", () => {
    expect(isDescendantPath(`${root}2`, root)).toBe(false);
    expect(isDescendantPath("Users.demo.Projects.saasparilla", root)).toBe(false);
  });

  it("does not match ancestors or siblings", () => {
    expect(isDescendantPath("Users.demo", root)).toBe(false);
    expect(isDescendantPath("Users.demo.Projects.other", root)).toBe(false);
  });

  it("treats the empty ancestor as the implicit root", () => {
    expect(isDescendantPath("anything.at.all", "")).toBe(true);
  });
});
