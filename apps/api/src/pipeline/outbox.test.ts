// describeFailure exists because a blank failedReason is a dead end: the
// failed queue is where bullmq_jobs_failed sends an operator, and librdkafka
// can reject with an object whose `message` is empty.
import { describe, expect, it } from "vitest";
import { describeFailure } from "./outbox.service.ts";

describe("describeFailure", () => {
  it("passes a normal Error through untouched", () => {
    const original = new Error("all broker connections are down");
    expect(describeFailure(original)).toBe(original);
  });

  it("rebuilds a message from an Error whose message is empty", () => {
    const blank = Object.assign(new Error(""), { code: -195, origin: "librdkafka" });
    const described = describeFailure(blank);
    expect(described.message).toContain("code=-195");
    expect(described.message).toContain("origin=librdkafka");
  });

  it("keeps the original stack so the throw site is still findable", () => {
    const blank = Object.assign(new Error(""), { code: 7 });
    blank.stack = "Error\n    at relay (outbox.service.ts:1:1)";
    expect(describeFailure(blank).stack).toContain("outbox.service.ts");
  });

  it("handles a non-Error rejection", () => {
    expect(describeFailure("timed out").message).toContain("timed out");
  });

  it("says so when there is genuinely nothing to report", () => {
    expect(describeFailure(new Error("")).message).toContain("no detail");
  });
});
