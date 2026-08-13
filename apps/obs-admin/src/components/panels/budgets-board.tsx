// Section 5: the red/green board — every budget in perf/budgets.json against
// its live value (05-obs-admin.md §5). This page is what obs-verify and the
// snapshot suite screenshot, so it has to be legible at a glance and honest
// when it cannot measure something.
//
// Three non-pass states, deliberately distinct from FAIL:
//   offline  — only the bench/ui-spec can measure it
//   pending  — the producing metric arrives in a later milestone
//   no query — a budget exists with no expression: a bug, said out loud
// Collapsing any of them into "FAIL" would cry wolf; into "PASS" would lie.
import { useQueries } from "@tanstack/react-query"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { formatValue, type Unit } from "@/lib/format"
import { instant, latestValue } from "@/prom/client"
import { budgetQuery } from "@/prom/budget-queries"
import { useBudgets } from "@/prom/hooks"
import { useObsWindow } from "@/state"

type Verdict = "pass" | "fail" | "offline" | "pending" | "noquery" | "nodata"

const unitFor = (id: string): Unit => {
  if (id.endsWith("_ms")) return "ms"
  if (id.endsWith("_s") || id.endsWith("_seconds")) return "seconds"
  if (id.includes("error_rate") || id.includes("ratio")) return "ratio"
  return "count"
}

const VERDICT_TEXT: Record<Verdict, string> = {
  pass: "PASS",
  fail: "FAIL",
  offline: "n/a — needs bench run",
  pending: "n/a — not built yet",
  noquery: "no query — this is a bug",
  nodata: "no data in window",
}

export function BudgetsBoard() {
  const budgets = useBudgets()
  const { rangeLiteral } = useObsWindow()
  const ids = Object.keys(budgets.data?.values ?? {}).sort()

  // One useQueries call rather than a hook per row: the header has to say
  // "N of M passing", which means the parent needs every verdict.
  const results = useQueries({
    queries: ids.map((id) => {
      const spec = budgetQuery(id)
      // replaceAll: a string pattern with .replace substitutes only the FIRST
      // occurrence, and the error-rate expression carries three windows — the
      // half-substituted query was a Prometheus parse error rendered as
      // "no data".
      const query =
        spec?.kind === "promql" ? spec.query.replaceAll("{{range}}", rangeLiteral) : null
      return {
        queryKey: ["budget", id, query, rangeLiteral],
        enabled: query !== null,
        queryFn: async () => (query === null ? null : latestValue(await instant(query))),
      }
    }),
  })

  const rows = ids.map((id, index) => {
    const spec = budgetQuery(id)
    const target = budgets.data?.values[id] ?? null
    const result = results[index]
    const measured = (result?.data ?? null) as number | null

    let verdict: Verdict
    if (spec === undefined) verdict = "noquery"
    else if (spec.kind === "offline") verdict = "offline"
    else if (spec.kind === "pending") verdict = "pending"
    else if (result?.isPending === true) verdict = "nodata"
    else if (measured === null) verdict = "nodata"
    else verdict = target !== null && measured <= target ? "pass" : "fail"

    const note =
      spec?.kind === "offline"
        ? `measured by ${spec.measuredBy}`
        : spec?.kind === "pending"
          ? `arrives in ${spec.milestone}`
          : spec?.kind === "promql"
            ? (spec.note ?? spec.query.replaceAll("{{range}}", rangeLiteral))
            : "add an entry to budget-queries.ts"

    return { id, target, measured, verdict, note, unit: unitFor(id) }
  })

  const measurable = rows.filter((row) => row.verdict === "pass" || row.verdict === "fail")
  const passing = measurable.filter((row) => row.verdict === "pass").length
  // Only rows that SHOULD have a number and don't — offline and pending
  // budgets are accounted for elsewhere and are not a gap in coverage.
  const unmeasured = rows.filter(
    (row) => row.verdict === "nodata" && budgetQuery(row.id)?.kind === "promql",
  ).length

  return (
    <Card data-slot="budgets-board">
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          Budgets
          {budgets.isSuccess ? (
            <span className="text-muted-foreground font-mono text-sm" data-slot="budget-summary">
              {passing} of {measurable.length} passing
              {/* A budget that returns nothing is UNMEASURED, not fine. It
                  leaves the denominator above, so without this the header
                  reads "5 of 5 passing" on a quiet window while three
                  budgets are being checked by nobody. */}
              {unmeasured > 0 ? ` · ${unmeasured} unmeasured` : ""}
            </span>
          ) : null}
        </CardTitle>
        <CardDescription>
          perf/budgets.json, served by the API. Budgets change in git — never here.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {budgets.isPending ? (
          <Skeleton className="h-48 w-full" data-slot="panel-skeleton" />
        ) : budgets.isError ? (
          <Alert variant="destructive" data-slot="budgets-error">
            <AlertTitle>Budgets unavailable</AlertTitle>
            <AlertDescription>
              {(budgets.error as Error).message} The panels above only need Prometheus, so they
              keep working.
            </AlertDescription>
          </Alert>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Budget</TableHead>
                <TableHead className="text-right">Target</TableHead>
                <TableHead className="text-right">Current</TableHead>
                <TableHead className="text-right">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} data-slot="budget-row" data-verdict={row.verdict}>
                  <TableCell>
                    <span className="font-mono text-xs">{row.id}</span>
                    <span className="text-muted-foreground block text-xs">{row.note}</span>
                  </TableCell>
                  <TableCell className="text-right font-mono tabular-nums">
                    {formatValue(row.target, row.unit)}
                  </TableCell>
                  <TableCell className="text-right font-mono tabular-nums">
                    {row.verdict === "pass" || row.verdict === "fail"
                      ? formatValue(row.measured, row.unit)
                      : "–"}
                  </TableCell>
                  <TableCell className="text-right">
                    {row.verdict === "pass" ? (
                      <Badge className="bg-chart-2 text-background">PASS</Badge>
                    ) : row.verdict === "fail" ? (
                      <Badge variant="destructive">FAIL</Badge>
                    ) : (
                      <span className="text-muted-foreground text-xs">
                        {VERDICT_TEXT[row.verdict]}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
