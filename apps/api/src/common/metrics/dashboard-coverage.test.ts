// observability.md §2: "every metric here must appear on at least one
// dashboard panel or one budget assertion — an unwatched metric is deleted."
// That is a rule with teeth only if something checks it, so this does.
//
// The provisioned Grafana dashboard is the source checked here; the obs-admin
// budget queries are checked by their own test in that app (T9.4). Pending
// metrics are exempt until their producer exists — a panel for a series
// nothing emits proves nothing — but the moment one goes live it needs a home.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findUpOrThrow } from "../find-up.ts";
import { METRIC_CATALOG } from "./catalog.ts";

const DASHBOARD = findUpOrThrow(join("obs", "grafana", "dashboards", "saasparilla.json"));

interface Panel {
  title?: string;
  type?: string;
  gridPos?: { h: number; w: number; x: number; y: number };
  targets?: { expr?: string; refId?: string }[];
}

const dashboard = JSON.parse(readFileSync(DASHBOARD, "utf8")) as {
  uid?: string;
  editable?: boolean;
  panels?: Panel[];
};
const panels = dashboard.panels ?? [];
const exprs = panels.flatMap((p) => (p.targets ?? []).map((t) => t.expr ?? ""));

/** Histogram queries name the derived series, not the metric. */
const SUFFIXES = ["", "_bucket", "_sum", "_count"];

const isWatched = (name: string, aliases: string[] = []): boolean =>
  [name, ...aliases].some((candidate) =>
    SUFFIXES.some((suffix) =>
      exprs.some((expr) => new RegExp(`\\b${candidate}${suffix}\\b`).test(expr)),
    ),
  );

describe("the provisioned Grafana dashboard", () => {
  it("parses, and every panel has a query (guard against a vacuous pass)", () => {
    expect(panels.length).toBeGreaterThanOrEqual(12);
    for (const panel of panels) {
      expect(panel.targets?.length, `panel '${panel.title}' has no query`).toBeGreaterThan(0);
      for (const target of panel.targets ?? []) expect(target.expr, panel.title).toBeTruthy();
    }
  });

  it("watches every live metric in the catalog", () => {
    const unwatched = METRIC_CATALOG.filter((m) => m.status === "live")
      .filter((m) => !isWatched(m.name, m.alias))
      .map((m) => m.name);
    expect(unwatched, "unwatched metrics must get a panel or be deleted").toEqual([]);
  });

  it("queries nothing the catalog does not declare", () => {
    // metric names in PromQL: identifiers not followed by '(' (that would be a
    // function) and not PromQL keywords
    const KEYWORDS = new Set(["by", "le", "on", "without", "and", "or", "unless", "offset"]);
    const known = new Set(
      METRIC_CATALOG.flatMap((m) => [
        ...SUFFIXES.map((s) => `${m.name}${s}`),
        ...(m.alias ?? []),
      ]),
    );
    const unknown = new Set<string>();
    for (const expr of exprs) {
      // label matchers and grouping lists hold LABEL names, not metric names
      const bare = expr.replace(/\{[^}]*\}/g, "").replace(/\b(by|without)\s*\([^)]*\)/g, "");
      for (const match of bare.matchAll(/\b([a-z_][a-z0-9_]{4,})\b(\s*\()?/gi)) {
        const name = match[1]!;
        if (match[2] !== undefined || KEYWORDS.has(name)) continue; // function call
        // prom-client's default-metric family; §2 documents it as one row
        if (/^(process_|nodejs_)/.test(name)) continue;
        if (!known.has(name)) unknown.add(name);
      }
    }
    expect([...unknown]).toEqual([]);
  });

  it("is read-only and stably identified — dashboards change in git only", () => {
    expect(dashboard.uid).toBe("saasparilla");
    expect(dashboard.editable).toBe(false);
  });

  it("lays panels out without overlaps", () => {
    const cells = new Set<string>();
    for (const panel of panels) {
      const pos = panel.gridPos!;
      expect(pos, panel.title).toBeDefined();
      expect(pos.x + pos.w, `panel '${panel.title}' runs past the 24-column grid`).toBeLessThanOrEqual(24);
      for (let x = pos.x; x < pos.x + pos.w; x++)
        for (let y = pos.y; y < pos.y + pos.h; y++) {
          const cell = `${x},${y}`;
          expect(cells.has(cell), `panel '${panel.title}' overlaps another at ${cell}`).toBe(false);
          cells.add(cell);
        }
    }
  });
});
