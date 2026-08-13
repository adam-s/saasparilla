// The resolver, without a database. What it decides reaches Postgres as
// `at time zone '<value>'` on every query, so a wrong answer here is not a
// wrong label — it is every number in the product.
import { describe, expect, it } from "vitest";
import { isValidTimezone, resolveAnalyticsTimezone, TimezoneConfigError } from "./timezone.ts";

describe("resolveAnalyticsTimezone", () => {
  it("prefers ANALYTICS_TZ over TZ", () => {
    // The point of the setting: a process whose shell exported TZ can still be
    // told which zone the PRODUCT computes in.
    expect(resolveAnalyticsTimezone({ ANALYTICS_TZ: "Asia/Tokyo", TZ: "UTC" })).toBe("Asia/Tokyo");
  });

  it("falls back to TZ, keeping 01-domain.md's documented behaviour", () => {
    expect(resolveAnalyticsTimezone({ TZ: "America/New_York" })).toBe("America/New_York");
  });

  it("falls back to the host zone when neither is set", () => {
    // Asserted against Intl rather than a literal: the host's zone is whatever
    // the machine running the suite has, and hardcoding one would make this
    // test a statement about the CI box.
    expect(resolveAnalyticsTimezone({})).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it("ignores an empty value rather than treating it as a zone", () => {
    // `ANALYTICS_TZ=` in a .env file is "unset", not "the empty zone" — the
    // same trap as an empty ANTHROPIC_API_KEY resolving a provider (T12.0).
    expect(resolveAnalyticsTimezone({ ANALYTICS_TZ: "", TZ: "Asia/Tokyo" })).toBe("Asia/Tokyo");
  });

  it("is what bootstrap calls, so a bad zone stops the process deliberately", async () => {
    // Not an incidental throw from whichever module happens to read the zone
    // first. Until now the failure came from McpService.onModuleInit, which has
    // nothing to do with configuration and would stop happening the moment MCP
    // was removed — the DECISIONS claim "throws at STARTUP" was true by luck.
    // configureApp now calls this by name, and the behaviour is pinned here.
    const original = process.env["ANALYTICS_TZ"];
    process.env["ANALYTICS_TZ"] = "Nope/Nowhere";
    try {
      const { configureApp } = await import("../bootstrap.ts");
      expect(() => configureApp({} as never)).toThrow(TimezoneConfigError);
    } finally {
      if (original === undefined) delete process.env["ANALYTICS_TZ"];
      else process.env["ANALYTICS_TZ"] = original;
    }
  });

  it("throws on a zone that does not exist, naming the setting", () => {
    // At startup, not at query time: reaching Postgres with a bad zone fails
    // every request with a database error that names neither the env var nor
    // the fix.
    expect(() => resolveAnalyticsTimezone({ ANALYTICS_TZ: "Nope/Nowhere" })).toThrow(
      TimezoneConfigError,
    );
    expect(() => resolveAnalyticsTimezone({ ANALYTICS_TZ: "Nope/Nowhere" })).toThrow(
      /ANALYTICS_TZ='Nope\/Nowhere'/,
    );
  });

  it("accepts what Postgres accepts, and rejects what neither knows", () => {
    // The point of validating at all is that this string is interpolated into
    // `at time zone '<value>'`. So the set that matters is Postgres's, and the
    // two were MEASURED against each other rather than assumed: UTC,
    // America/New_York, EST, PST, GMT, Etc/GMT+5 and Asia/Tokyo are all
    // accepted by both, and `Mars/Olympus` by neither. No name gets past this
    // check and then fails in the database.
    for (const zone of ["UTC", "America/New_York", "EST", "PST", "GMT", "Etc/GMT+5", "Asia/Tokyo"])
      expect(isValidTimezone(zone)).toBe(true);
    expect(isValidTimezone("Mars/Olympus")).toBe(false);
  });

  it("does NOT protect you from a fixed-offset zone — a documented limitation", () => {
    // `EST` is a real tzdata entry and a fixed -05: measured against Postgres
    // in August it reads 07:36 where America/New_York reads 08:36, because it
    // has no DST rules at all. Both layers agree on that reading, so nothing in
    // the product disagrees with itself — a deployment set to EST is simply
    // an hour off for half the year, consistently. Rejecting it here would also
    // reject UTC and GMT, which are the sane fixed zones and one is our
    // default; so this is a note, not a guard. Prefer Region/City.
    expect(isValidTimezone("EST")).toBe(true);
  });
});
