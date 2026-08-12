// The catalog is a contract with 01-domain.md and with both frontends: an id
// change silently breaks saved dashboards, so the ids are pinned here.
import { describe, expect, it } from "vitest";
import { METRICS, catalog, metricById, metricIds } from "./metrics.catalog.ts";

describe("metric catalog", () => {
  it("holds exactly the 01-domain.md catalog, in order", () => {
    expect(metricIds()).toEqual([
      "sessions.count",
      "tokens.total",
      "tokens.output",
      "tokens.cache_read",
      "cost.estimated",
      "session.duration.p50",
      "session.duration.p90",
      "turns.per_session.p50",
      "tools.calls",
      "tools.error_rate",
      "focus.time",
      "cache.hit_ratio",
    ]);
  });

  it("gives every metric a name, unit, tooltip, and at least one groupBy", () => {
    for (const metric of METRICS) {
      expect(metric.name.length, metric.id).toBeGreaterThan(0);
      expect(metric.description.length, metric.id).toBeGreaterThan(10);
      expect(metric.groupBys.length, metric.id).toBeGreaterThan(0);
    }
  });

  it("gives every strategy the fields its executor needs", () => {
    for (const metric of METRICS) {
      if (metric.strategy === "sql") expect(metric.aggregate, metric.id).toBeTruthy();
      if (metric.strategy === "quickselect") {
        expect(metric.value, metric.id).toBeTruthy();
        expect(metric.percentile, metric.id).toBeGreaterThan(0);
      }
    }
  });

  it("keeps tool grouping to tool-table metrics only", () => {
    for (const metric of METRICS) {
      if (metric.groupBys.includes("tool")) expect(metric.source).toBe("tool_calls");
    }
  });

  it("does not leak SQL into the public catalog", () => {
    const entry = catalog().find((m) => m.id === "tools.error_rate")!;
    expect(Object.keys(entry).sort()).toEqual(["description", "groupBys", "id", "name", "unit"]);
    expect(metricById("tools.error_rate")?.aggregate).toContain("is_error");
  });

  it("returns undefined for an unknown id", () => {
    expect(metricById("tokens.totl")).toBeUndefined();
  });
});
