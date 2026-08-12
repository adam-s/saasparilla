// The catalog is only worth having if it cannot drift from the spec or from
// the code, so this test enumerates BOTH sources of truth and compares them:
// the §2 table parsed out of docs/observability.md, and the prom-client
// registry itself. Adding a metric to one place alone fails here.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { METRIC_CATALOG, liveApiMetrics, type CatalogEntry } from "./catalog.ts";
import { registry } from "./registry.ts";

/** Walks up from the working directory: this file is compiled as CommonJS, so
 * neither import.meta nor a fixed relative depth is dependable here. */
function findDoc(): string {
  let dir = process.cwd();
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, "docs", "observability.md");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`docs/observability.md not found above ${process.cwd()}`);
}

const DOC = findDoc();

interface DocRow {
  names: string[];
  type: string;
  labels: string[];
}

/** `pg_pool_{total,idle,waiting}` → three names; `a` / `b` → two. */
function expandNames(cell: string): string[] {
  const names: string[] = [];
  for (const token of cell.match(/`[^`]+`/g) ?? []) {
    const raw = token.slice(1, -1).replace(/\\_/g, "_");
    const brace = /^(\w+)\{([\w,]+)\}(\w*)$/.exec(raw);
    if (brace === null) names.push(raw);
    else for (const part of brace[2]!.split(",")) names.push(`${brace[1]!}${part}${brace[3]!}`);
  }
  return names;
}

/** Parses the §2 table; the section ends at the next `##` heading. */
function parseDocTable(): DocRow[] {
  const text = readFileSync(DOC, "utf8");
  const start = text.indexOf("## 2. Metrics catalog");
  expect(start, "docs/observability.md §2 heading moved").toBeGreaterThan(-1);
  const end = text.indexOf("\n## ", start + 1);
  const section = text.slice(start, end === -1 ? undefined : end);

  const rows: DocRow[] = [];
  for (const line of section.split("\n")) {
    if (!line.startsWith("| ") || line.startsWith("| ---") || line.startsWith("| metric")) continue;
    const cells = line.split("|").map((c) => c.trim());
    const names = expandNames(cells[1] ?? "");
    if (names.length === 0) continue;
    const labels = (cells[3] ?? "")
      .split(",")
      .map((l) => l.trim().replace(/`/g, ""))
      .filter((l) => l !== "" && l !== "—");
    rows.push({ names, type: (cells[2] ?? "").trim(), labels });
  }
  return rows;
}

const byName = new Map<string, CatalogEntry>(METRIC_CATALOG.map((m) => [m.name, m]));

describe("metric catalog", () => {
  const docRows = parseDocTable();

  it("parses the documented table (guard against a silently empty parse)", () => {
    expect(docRows.length).toBeGreaterThanOrEqual(14);
    expect(docRows.flatMap((r) => r.names)).toContain("http_request_duration_seconds");
    expect(docRows.find((r) => r.names.includes("pg_pool_idle"))).toBeDefined();
  });

  it("lists exactly the metrics documented in observability.md §2", () => {
    const documented = new Set(docRows.flatMap((r) => r.names));
    expect([...byName.keys()].sort()).toEqual([...documented].sort());
  });

  it("agrees with the doc on type and labels", () => {
    for (const row of docRows) {
      for (const name of row.names) {
        const entry = byName.get(name)!;
        // the defaults row documents no type ("—"): prom-client owns it
        if (row.type === "counter" || row.type === "gauge" || row.type === "histogram")
          expect(entry.type, name).toBe(row.type);
        if (row.labels.length > 0) expect(entry.labels, name).toEqual(row.labels);
        else expect(entry.labels, name).toEqual([]);
      }
    }
  });

  it("registers every live API metric with the documented labels", async () => {
    const json = await registry.getMetricsAsJSON();
    for (const entry of liveApiMetrics()) {
      const found = json.find((m) => m.name === entry.name);
      expect(found, `${entry.name} is live but missing from the registry`).toBeDefined();
      expect(found!.type, entry.name).toBe(entry.type);
      const metric = registry.getSingleMetric(entry.name) as { labelNames?: string[] };
      expect([...(metric.labelNames ?? [])].sort(), entry.name).toEqual([...entry.labels].sort());
    }
  });

  it("does NOT register pending metrics — an unproduced gauge reading 0 is a lie", () => {
    for (const entry of METRIC_CATALOG.filter((m) => m.status === "pending")) {
      expect(entry.pendingUntil, `${entry.name} must name the milestone`).toMatch(/^M\d$/);
      expect(registry.getSingleMetric(entry.name), entry.name).toBeUndefined();
    }
  });

  it("has no metric in the registry that the catalog does not document", async () => {
    const undocumented = (await registry.getMetricsAsJSON())
      .map((m) => m.name)
      .filter((name) => !byName.has(name))
      // prom-client's collectDefaultMetrics family; §2 names it as one row
      .filter((name) => !/^(process_|nodejs_)/.test(name));
    expect(undocumented).toEqual([]);
  });
});
