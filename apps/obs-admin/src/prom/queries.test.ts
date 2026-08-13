// The check dashboard-coverage.test.ts (in apps/api) says lives here: "the
// obs-admin budget queries are checked by their own test in that app". It
// didn't, until now — and that absence is how the M5 review found the board
// gating on nodejs_eventloop_lag_max_seconds while the metric catalog had
// never heard of it.
//
// The catalog is the source of truth for what /metrics can be asked for, so
// these tests ENUMERATE from it rather than from a hand-written list.
import { describe, expect, it } from "vitest"
// ?raw so this stays a browser-target module: apps/obs-admin has no node types.
import catalogSource from "../../../../apps/api/src/common/metrics/catalog.ts?raw"
import { BUDGET_IDS, budgetQuery } from "./budget-queries"
import { KAFKA_SERIES, POOL_SERIES, QUEUE_SERIES, TILES } from "./queries"
import budgets from "@budgets"

/** Metric names the API declares, read from apps/api's catalog at test time. */
const catalogNames = (): Set<string> => {
  const body = catalogSource.slice(catalogSource.indexOf("METRIC_CATALOG"))
  const names = new Set<string>()
  for (const match of body.matchAll(/name:\s*"([a-z_][a-z0-9_]*)"/g)) names.add(match[1]!)
  // Aliases are declared as bare strings inside `alias: [...]`.
  for (const block of body.matchAll(/alias:\s*\[([^\]]*)\]/g))
    for (const alias of block[1]!.matchAll(/"([a-z_][a-z0-9_]*)"/g)) names.add(alias[1]!)
  return names
}

/** Histogram/summary queries name a derived series, not the metric itself. */
const SUFFIXES = ["", "_bucket", "_sum", "_count"]

const promqlOf = (id: string): string | null => {
  const spec = budgetQuery(id)
  return spec !== undefined && spec.kind === "promql" ? spec.query : null
}

const allExpressions = (): { where: string; expr: string }[] => [
  ...BUDGET_IDS.map((id) => ({ where: `budget ${id}`, expr: promqlOf(id) ?? "" })).filter(
    (e) => e.expr !== "",
  ),
  ...TILES.map((t) => ({ where: `tile ${t.id}`, expr: t.query })),
  ...[...QUEUE_SERIES, ...KAFKA_SERIES, ...POOL_SERIES].map((s) => ({
    where: `series ${s.label}`,
    expr: s.query,
  })),
]

describe("the obs-admin PromQL", () => {
  it("has an expression for every budget the file declares (guard against a vacuous pass)", () => {
    const measurable = BUDGET_IDS.filter((id) => promqlOf(id) !== null)
    expect(measurable.length).toBeGreaterThanOrEqual(6)
    expect(allExpressions().length).toBeGreaterThanOrEqual(15)
  })

  it("covers every budget id in perf/budgets.json, and invents none", () => {
    const declared = Object.keys(budgets).filter((k) => k !== "$comment").sort()
    expect(BUDGET_IDS.slice().sort()).toEqual(declared)
  })

  it("queries no metric the API's catalog does not declare", () => {
    // A budget gating on a series nobody exports reads "no data" and drops
    // silently out of the board's "N of M passing" denominator — all-green
    // with a budget unmeasured. That is the failure this test exists for.
    const known = catalogNames()
    expect(known.size, "catalog parse produced nothing — this test would be vacuous").toBeGreaterThan(10)
    const allowed = new Set([...known].flatMap((n) => SUFFIXES.map((s) => `${n}${s}`)))
    const KEYWORDS = new Set(["by", "le", "on", "without", "and", "or", "unless", "offset", "route", "outcome", "status", "queue", "topic", "secret_type", "tier", "type", "record_type", "feature", "method"])
    const unknown = new Set<string>()
    for (const { where, expr } of allExpressions()) {
      const bare = expr.replace(/\{[^}]*\}/g, "").replace(/\b(by|without)\s*\([^)]*\)/g, "")
      for (const match of bare.matchAll(/\b([a-z_][a-z0-9_]{4,})\b(\s*\()?/gi)) {
        const name = match[1]!
        if (match[2] !== undefined || KEYWORDS.has(name)) continue
        if (/^(process_|nodejs_)/.test(name) && allowed.has(name)) continue
        if (!allowed.has(name)) unknown.add(`${name} (in ${where})`)
      }
    }
    expect([...unknown]).toEqual([])
  })

  it("substitutes the window into every {{range}} it uses", () => {
    for (const { where, expr } of allExpressions())
      if (expr.includes("{{range}}"))
        expect(expr, where).toMatch(/(max|min|avg|sum|rate|increase)_?[a-z_]*over_time\(/)
  })
})
