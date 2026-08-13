import { describe, expect, it } from "vitest";
import { dltTopic, parseTransport, TOPIC_EVENTS } from "./transport.ts";

describe("parseTransport", () => {
  it("defaults to kafka — the product path, not the test path", () => {
    expect(parseTransport(undefined)).toBe("kafka");
    expect(parseTransport("")).toBe("kafka");
  });

  it("accepts the two real values", () => {
    expect(parseTransport("kafka")).toBe("kafka");
    expect(parseTransport("direct")).toBe("direct");
  });

  it("throws on anything else instead of silently meaning kafka", () => {
    // A test that sets TRANSPORT=Direct must fail at boot, not route its
    // events into a topic nothing is consuming and then assert on an empty
    // table twenty seconds later.
    for (const bad of ["Direct", "DIRECT", "kafka ", "none", "true"])
      expect(() => parseTransport(bad)).toThrow(/TRANSPORT must be/);
  });
});

describe("dltTopic", () => {
  it("derives from the events topic so an override carries", () => {
    expect(dltTopic(TOPIC_EVENTS)).toBe("usage-events.dlt");
    expect(dltTopic("usage-events.test")).toBe("usage-events.test.dlt");
  });
});
