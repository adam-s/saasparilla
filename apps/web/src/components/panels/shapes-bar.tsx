// "Sessions by shape": one 100%-width stacked bar plus a legend of counts.
// Clicking a segment filters the sessions list to that shape.
import { useNavigate } from "react-router"
import { formatCompact } from "core"
import { useDateWindow, useMetrics } from "@/api/hooks"
import { SLOT, slotFailure, useSlots, valueOf } from "@/api/slots"
import type { QueryFilter } from "@/api/types"
import { PanelEmpty, PanelError, PanelSkeleton } from "@/components/states"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { shapeSwatch } from "@/lib/palette"
import { useRange, withRange } from "@/lib/url-state"

export function ShapesBar({ filters }: { filters?: QueryFilter[] }) {
  const [range] = useRange()
  const navigate = useNavigate()
  const window = useDateWindow(range, new Date())
  const slots = useSlots()
  const metric = slots.id(SLOT.panelShapes)
  const slotProblem = slotFailure(slots, metric ? [metric] : null)

  const query = useMetrics(
    metric
      ? {
          metrics: [metric],
          groupBy: "shape",
          filters,
          timeDimension: { granularity: null, start: window.start, end: window.end },
          limit: 100,
        }
      : null
  )

  const shapes = (query.data?.rows ?? [])
    .map((row) => ({ shape: String(row.group ?? "(unknown)"), count: valueOf(row, metric) ?? 0 }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count)

  const total = shapes.reduce((sum, entry) => sum + entry.count, 0)
  const go = (shape: string) => navigate(withRange(`/sessions?shape=${shape}`, range))

  return (
    <Card data-slot="shapes-bar">
      <CardHeader>
        <CardTitle>Sessions by shape</CardTitle>
        <CardDescription>
          How each conversation went, classified at ingest.
          {query.data?.nextCursor != null ? " First page of shapes only." : ""}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {slotProblem ? (
          <PanelError error={slotProblem} onRetry={slots.refetch} />
        ) : query.isPending || slots.isLoading ? (
          <PanelSkeleton rows={3} />
        ) : query.isError ? (
          <PanelError error={query.error} onRetry={() => void query.refetch()} />
        ) : total === 0 ? (
          <PanelEmpty title="No sessions in this period." />
        ) : (
          <div className="flex flex-col gap-4">
            {/* role="group", not "img": img children are presentational, which
                would strip the clickable segments from the accessibility tree. */}
            <div
              className="flex h-6 w-full overflow-hidden rounded-md"
              role="group"
              aria-label={`Sessions by shape: ${shapes.map((s) => `${s.shape} ${s.count}`).join(", ")}`}
            >
              {shapes.map((entry) => (
                <button
                  key={entry.shape}
                  type="button"
                  onClick={() => go(entry.shape)}
                  className={`h-full ${shapeSwatch(entry.shape).dot}`}
                  style={{ width: `${(entry.count / total) * 100}%` }}
                  aria-label={`${entry.shape}: ${entry.count} sessions`}
                  title={`${entry.shape}: ${entry.count}`}
                />
              ))}
            </div>
            <ul className="flex flex-wrap gap-x-4 gap-y-2">
              {shapes.map((entry) => (
                <li key={entry.shape}>
                  <button
                    type="button"
                    onClick={() => go(entry.shape)}
                    className="flex items-center gap-1.5 text-sm hover:underline"
                  >
                    <span
                      className={`size-2 rounded-full ${shapeSwatch(entry.shape).dot}`}
                      aria-hidden="true"
                    />
                    {entry.shape}
                    <span className="text-muted-foreground tabular-nums">
                      {formatCompact(entry.count)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
