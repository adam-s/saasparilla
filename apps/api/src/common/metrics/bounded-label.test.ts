import { describe, expect, it } from "vitest";
import { BoundedLabel } from "./bounded-label.ts";

describe("BoundedLabel", () => {
  it("keeps values verbatim while under the cap", () => {
    const label = new BoundedLabel(3);
    expect(label.value("hook.stop")).toBe("hook.stop");
    expect(label.value("hook.postToolUse")).toBe("hook.postToolUse");
    expect(label.size).toBe(2);
  });

  it("collapses everything past the cap to 'other' without growing", () => {
    const label = new BoundedLabel(2);
    label.value("a");
    label.value("b");
    for (let i = 0; i < 1000; i++) expect(label.value(`spam-${i}`)).toBe("other");
    expect(label.size).toBe(2);
  });

  it("still admits values it already knows once full", () => {
    const label = new BoundedLabel(2);
    label.value("a");
    label.value("b");
    label.value("c"); // rejected
    expect(label.value("a")).toBe("a");
  });

  it("maps the empty string to the overflow label — '' is not a series name", () => {
    const label = new BoundedLabel(5);
    expect(label.value("")).toBe("other");
  });
});
