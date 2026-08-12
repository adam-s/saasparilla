// "Top tools": rows of name + count + a proportional bar. Deliberately not a
// chart library — a bar list is a div whose width is a percentage, and the
// category color carries which kind of tool it is.
import { formatCompact, formatRatio, toolCategory } from "core"
import { useDateWindow, useMetrics } from "@/api/hooks"
import { SLOT, slotFailure, useSlots, valueOf } from "@/api/slots"
import type { QueryFilter } from "@/api/types"
import { PanelEmpty, PanelError, PanelSkeleton } from "@/components/states"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { categorySwatch } from "@/lib/palette"
import { useRange } from "@/lib/url-state"

const TOP_N = 8

export function TopTools({ filters }: { filters?: QueryFilter[] }) {
  const [range] = useRange()
  const window = useDateWindow(range, new Date())
  const slots = useSlots()
  const metrics = slots.ids(SLOT.panelTools, SLOT.panelToolErrors)
  const slotProblem = slotFailure(slots, metrics)

  const query = useMetrics(
    metrics
      ? {
          metrics,
          groupBy: "tool",
          filters,
          timeDimension: { granularity: null, start: window.start, end: window.end },
          limit: 500,
        }
      : null
  )

  const callsId = slots.id(SLOT.panelTools)
  const errorsId = slots.id(SLOT.panelToolErrors)
  // Rows arrive ordered by group name (03-api.md), so "top" is ranked here.
  const tools = (query.data?.rows ?? [])
    .map((row) => ({
      name: String(row.group ?? "(unknown)"),
      calls: valueOf(row, callsId) ?? 0,
      errorRate: valueOf(row, errorsId),
    }))
    .sort((a, b) => b.calls - a.calls)
    .slice(0, TOP_N)

  const max = Math.max(1, ...tools.map((t) => t.calls))
  // The query asks for one page of tool groups; if the API says there are more,
  // "top 8" was picked from a partial list and the panel says so rather than
  // implying it ranked everything.
  const truncated = query.data?.nextCursor != null

  return (
    <Card data-slot="top-tools">
      <CardHeader>
        <CardTitle>Top tools</CardTitle>
        <CardDescription>
          Calls in this period, by tool.
          {truncated ? " Ranked over the first page of tools only." : ""}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {/* A failed catalog leaves this panel with no metric id to ask for, and
            a parked query stays "pending" forever — so the resolver's error
            comes first, before any loading branch. */}
        {slotProblem ? (
          <PanelError error={slotProblem} onRetry={slots.refetch} />
        ) : query.isPending || slots.isLoading ? (
          <PanelSkeleton rows={6} />
        ) : query.isError ? (
          <PanelError error={query.error} onRetry={() => void query.refetch()} />
        ) : tools.length === 0 ? (
          <PanelEmpty title="No tool calls in this period." />
        ) : (
          <ul className="flex flex-col gap-2">
            {tools.map((tool) => (
              <li key={tool.name} className="flex items-center gap-3">
                <span className="w-28 shrink-0 truncate text-sm">{tool.name}</span>
                <span className="bg-muted h-4 flex-1 overflow-hidden rounded-sm">
                  <span
                    className={`block h-full rounded-sm ${categorySwatch(toolCategory(tool.name)).dot}`}
                    style={{ width: `${(tool.calls / max) * 100}%` }}
                  />
                </span>
                <span className="w-14 shrink-0 text-right text-sm tabular-nums">
                  {formatCompact(tool.calls)}
                </span>
                <span className="text-muted-foreground w-20 shrink-0 text-right text-xs tabular-nums">
                  {tool.errorRate !== null && tool.errorRate > 0
                    ? `· ${formatRatio(tool.errorRate)} err`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
