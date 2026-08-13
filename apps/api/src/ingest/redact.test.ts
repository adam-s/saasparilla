// The TS half of the redaction contract. The shared-fixture replay (the half
// that pins TS against the real detect-secrets library) is in
// test/parity.test.ts; these are the cases that only make sense in TS.
import { describe, expect, it } from "vitest";
import { redactEvent, redactString } from "./redact.ts";

describe("redactString — spans", () => {
  it("redacts the password, not the first matching text in the URL", () => {
    // Both halves are the string "pass": redacting by searching the match for
    // the captured TEXT would blank the username and store the password.
    const result = redactString("clone from https://pass:pass@git.example.com/repo.git");
    expect(result.value).toBe("clone from https://pass:[REDACTED:basic-auth]@git.example.com/repo.git");
  });

  it("leaves ordinary strings byte-identical", () => {
    const plain = "feat/kafka-outbox — 12 sessions, /Users/demo/Projects/api";
    expect(redactString(plain)).toEqual({ value: plain, counts: {} });
  });

  it("counts every occurrence, not every type", () => {
    const two = "AKIAIOSFODNN7EXAMPLE and AKIAIOSFODNN7EXAMPLX";
    expect(redactString(two).counts).toEqual({ "aws-key": 2 });
  });
});

describe("redactEvent", () => {
  it("walks nested payload values and totals the replacements", () => {
    const result = redactEvent({
      title: "fix AKIAIOSFODNN7EXAMPLE leak",
      nested: { branch: "ghp_012345678901234567890123456789012345", depth: 3 },
      list: ["xoxb-1234-5678-abcdef", "clean"],
    });
    expect(result.redactions).toBe(3);
    expect(result.counts).toEqual({ "aws-key": 1, "github-token": 1, "slack-token": 1 });
    expect(JSON.stringify(result.payload)).not.toContain("AKIA");
    expect(result.payload["nested"]).toMatchObject({ depth: 3 });
  });

  it("does not touch keys — a rewritten key would change the row's shape", () => {
    const result = redactEvent({ AKIAIOSFODNN7EXAMPLE: "value" });
    expect(Object.keys(result.payload)).toEqual(["AKIAIOSFODNN7EXAMPLE"]);
    expect(result.redactions).toBe(0);
  });
});
