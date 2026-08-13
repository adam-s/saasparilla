// The focus-time heatmap: 14 days × 24 hours of merged tool activity, drawn as
// plain <rect>s with hand-computed scales — no chart library. Fixed to the last
// 14 days on purpose (the range picker doesn't reach it), because the panel
// answers "when do I actually work?", not "how much this quarter?".
import { formatDuration } from "core"
import { useMetrics, useServerTimezone } from "@/api/hooks"
import { addDays, todayIn } from "@/api/range"
import { SLOT, slotFailure, useSlots, valueOf } from "@/api/slots"
import type { QueryFilter } from "@/api/types"
import { PanelEmpty, PanelError, PanelSkeleton } from "@/components/states"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

const DAYS = 14
const HOURS = 24
const CELL = 14
const GAP = 2
const LABEL_W = 34
const LABEL_H = 16
const STEPS = 5

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

/** 0 stays muted; everything else lands on one of five opacity steps. */
function step(seconds: number, max: number): number {
  if (seconds <= 0 || max <= 0) return 0
  return Math.min(STEPS, Math.ceil((seconds / max) * STEPS))
}

/** Weekday index (Monday = 0) of a calendar date. Framed in UTC so the
 *  reader's zone cannot move it — these are the SERVER's days, and a local-parts
 *  Date would make the label depend on who is looking. */
function weekdayOf(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7
}

const MONTHS = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" })

function labelFor(date: string, hour: number): string {
  const day = Number(date.slice(8, 10))
  const month = MONTHS.format(new Date(`${date}T00:00:00Z`))
  return `${WEEKDAYS[weekdayOf(date)]} ${month} ${day}, ${String(hour).padStart(2, "0")}:00`
}

export function FocusTimeSvg({ filters }: { filters?: QueryFilter[] }) {
  // The grid's days AND its hours are the server's, because the API buckets
  // them there — the columns below are not the reader's hours unless the two
  // zones agree, which is why the axis names the zone.
  const timezone = useServerTimezone()
  const end = timezone === undefined ? undefined : todayIn(timezone)
  const start = end === undefined ? undefined : addDays(end, -(DAYS - 1))
  const slots = useSlots()
  const metric = slots.id(SLOT.kpiFocus)
  const slotProblem = slotFailure(slots, metric ? [metric] : null)

  const query = useMetrics(
    metric && start !== undefined && end !== undefined
      ? {
          metrics: [metric],
          groupBy: null,
          filters,
          timeDimension: { granularity: "hour", start, end },
          limit: 500,
        }
      : null
  )

  // The API omits empty buckets, so the grid is built from dates and filled in.
  const byBucket = new Map<string, number>()
  for (const row of query.data?.rows ?? [])
    if (typeof row.ts === "string") byBucket.set(row.ts, valueOf(row, metric) ?? 0)

  const dates =
    start === undefined ? [] : Array.from({ length: DAYS }, (_, i) => addDays(start, i))
  const max = Math.max(0, ...byBucket.values())
  const width = LABEL_W + HOURS * (CELL + GAP)
  const height = DAYS * (CELL + GAP) + LABEL_H

  const totalSeconds = [...byBucket.values()].reduce((sum, value) => sum + value, 0)

  return (
    <Card data-slot="focus-heatmap">
      <CardHeader>
        <CardTitle>Focus time</CardTitle>
        <CardDescription>
          {/* Whose hours the columns are. Without it the grid reads as the
              reader's clock — with the API on UTC and a reader in
              America/Los_Angeles the column marked 09:00 is their 02:00. It
              belongs in the caption, not painted into the SVG, where it
              collided with the first row of cells. */}
          Last 14 days by hour in {timezone ?? "…"} — fixed window, independent of the
          range picker.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {slotProblem ? (
          <PanelError error={slotProblem} onRetry={slots.refetch} />
        ) : query.isPending || slots.isLoading ? (
          <PanelSkeleton rows={5} />
        ) : query.isError ? (
          <PanelError error={query.error} onRetry={() => void query.refetch()} />
        ) : max === 0 ? (
          <PanelEmpty title="No focus time in the last 14 days." />
        ) : (
          <div className="overflow-x-auto">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              width={width}
              height={height}
              role="img"
              aria-label={`Focus time heatmap: ${DAYS} days by hour, ${formatDuration(
                totalSeconds
              )} in total, busiest hour ${formatDuration(max)}`}
            >
              {dates.map((date, dayIndex) => {
                const y = dayIndex * (CELL + GAP)
                const weekday = WEEKDAYS[weekdayOf(date)]
                return (
                  <g key={date}>
                    <text
                      x={0}
                      y={y + CELL - 3}
                      className="fill-muted-foreground text-xs"
                      aria-hidden="true"
                    >
                      {weekday}
                    </text>
                    {Array.from({ length: HOURS }, (_, hour) => {
                      const seconds = byBucket.get(`${date}T${String(hour).padStart(2, "0")}:00`) ?? 0
                      const level = step(seconds, max)
                      return (
                        <rect
                          key={hour}
                          x={LABEL_W + hour * (CELL + GAP)}
                          y={y}
                          width={CELL}
                          height={CELL}
                          rx={3}
                          fill={level === 0 ? "var(--muted)" : "var(--chart-1)"}
                          fillOpacity={level === 0 ? 1 : level / STEPS}
                        >
                          <title>{`${labelFor(date, hour)} – ${formatDuration(seconds)}`}</title>
                        </rect>
                      )
                    })}
                  </g>
                )
              })}
              {[0, 6, 12, 18].map((hour) => (
                <text
                  key={hour}
                  x={LABEL_W + hour * (CELL + GAP)}
                  y={height - 4}
                  className="fill-muted-foreground text-xs"
                  aria-hidden="true"
                >
                  {String(hour).padStart(2, "0")}:00
                </text>
              ))}
            </svg>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
