// scripts/lib/obs.mjs is the shared parser behind api-bench, stress and the
// obs-verify skill — three consumers that must agree on what a counter delta
// and a histogram quantile MEAN. It has no test home of its own, so it lives
// here, in the package whose /metrics output it parses.
//
// Pinned because the +Inf parse was rewritten during the M5 review: it read
// `Number("+Inf")` → NaN, and only produced correct answers because
// prom-client happens to emit the overflow bucket last.
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain ESM verifier lib, no type declarations by design
import { parseArgs, parseMetrics, windowQuantile } from "../../../scripts/lib/obs.mjs";

interface Sample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

/** A cumulative histogram scrape: 90 fast observations, 10 past the top bound. */
const histogram = (order: "inf-last" | "inf-first"): Sample[] => {
  const bucket = (le: string, count: number): Sample => ({
    name: "http_request_duration_seconds_bucket",
    labels: { route: "/query", le },
    value: count,
  });
  const finite = [bucket("1", 0), bucket("5", 90)];
  const overflow = bucket("+Inf", 100);
  return order === "inf-last" ? [...finite, overflow] : [overflow, ...finite];
};

const empty: Sample[] = [];

describe("windowQuantile", () => {
  it("puts the +Inf bucket last however the scrape ordered it", () => {
    // Prometheus's rule: q·total lands in the overflow bucket, so the honest
    // answer is the last finite bound. Both orderings must agree — with
    // Number("+Inf") = NaN the second reading returned 0, understating
    // latency, which is the direction that turns a breached budget green.
    expect(windowQuantile(empty, histogram("inf-last"), "http_request_duration_seconds", 0.95)).toBe(5);
    expect(windowQuantile(empty, histogram("inf-first"), "http_request_duration_seconds", 0.95)).toBe(5);
  });

  it("subtracts the baseline scrape, so only the window's own observations count", () => {
    const before = histogram("inf-last");
    const after: Sample[] = [
      { name: "http_request_duration_seconds_bucket", labels: { route: "/query", le: "1" }, value: 50 },
      { name: "http_request_duration_seconds_bucket", labels: { route: "/query", le: "5" }, value: 140 },
      { name: "http_request_duration_seconds_bucket", labels: { route: "/query", le: "+Inf" }, value: 150 },
    ];
    // Deltas are 50 / 50 / 50, so the window observed 50, all of them at or
    // below 1 s: q·total = 47.5 interpolates to 0.95 inside the first bucket,
    // not the 5 s the cumulative scrape on its own would suggest.
    expect(windowQuantile(before, after, "http_request_duration_seconds", 0.95)).toBe(0.95);
  });

  it("returns null when the window observed nothing — not a flattering zero", () => {
    const same = histogram("inf-last");
    expect(windowQuantile(same, same, "http_request_duration_seconds", 0.95)).toBeNull();
  });
});

describe("parseMetrics", () => {
  it("reads +Inf, exponent notation and labels out of the exposition format", () => {
    const samples = parseMetrics(
      [
        "# HELP http_request_duration_seconds help text",
        "# TYPE http_request_duration_seconds histogram",
        'http_request_duration_seconds_bucket{route="/query",le="+Inf"} 100',
        "nodejs_eventloop_lag_max_seconds 5.11e-7",
        "",
      ].join("\n"),
    ) as Sample[];
    expect(samples).toHaveLength(2);
    expect(samples[0]!.labels).toEqual({ route: "/query", le: "+Inf" });
    expect(samples[1]!.value).toBeCloseTo(5.11e-7);
  });
});

describe("parseArgs", () => {
  const parse = (...argv: string[]): Map<string, string> =>
    parseArgs(["node", "script.mjs", ...argv]) as Map<string, string>;

  it("reads --key value pairs", () => {
    expect(parse("--api", "http://localhost:3001").get("api")).toBe("http://localhost:3001");
  });

  it("treats a valueless flag as a boolean instead of eating the next flag", () => {
    // The pairing loop set keep="--verbose" and dropped verbose entirely, so
    // `--keep --verbose` silently ran without either.
    const args = parse("--keep", "--verbose", "--label", "run");
    expect(args.has("keep")).toBe(true);
    expect(args.has("verbose")).toBe(true);
    expect(args.get("label")).toBe("run");
  });

  it("handles a trailing valueless flag", () => {
    expect(parse("--label", "run", "--keep").has("keep")).toBe(true);
  });
});
