// The catalog is a contract with 01-domain.md and with both frontends: an id
// change silently breaks saved dashboards, so the ids are pinned here.
import { describe, expect, it } from "vitest";
import { METRIC_ROLES, METRICS, catalog, metricById, metricIds } from "./metrics.catalog.ts";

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

  it("points every dashboard slot at a real metric", () => {
    for (const [role, id] of Object.entries(METRIC_ROLES))
      expect(metricById(id), role).toBeDefined();
  });

  it("fills every slot the web app asks for", () => {
    // Enumerated from 04-web-app.md's panels: KPI row, tokens chart, tools and
    // shapes panels. A slot deleted here white-screens a panel.
    expect(Object.keys(METRIC_ROLES).sort()).toEqual([
      "kpi.cost",
      "kpi.focus",
      "kpi.sessions",
      "kpi.tokens",
      "panel.shapes",
      "panel.toolErrors",
      "panel.tools",
      "series.tokensCacheRead",
      "series.tokensOutput",
      "series.tokensTotal",
    ]);
  });

  it("keeps metric ids out of slot names (the web-bundle grep would trip)", () => {
    for (const [role, id] of Object.entries(METRIC_ROLES))
      expect(role.includes(id), `${role} contains ${id}`).toBe(false);
  });
});
