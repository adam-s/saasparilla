// "Tokens over time": stacked areas for output / input / cache-read.
// Input isn't its own metric — the catalog defines total as input + output, so
// input is derived here rather than adding a redundant metric.
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts"
import { formatCompact } from "core"
import { useDateWindow, useMetrics } from "@/api/hooks"
import { bucketsIn, granularityFor } from "@/api/range"
import { SLOT, slotFailure, useSlots, valueOf } from "@/api/slots"
import type { QueryFilter } from "@/api/types"
import { PanelEmpty, PanelError, PanelSkeleton } from "@/components/states"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import { useRange } from "@/lib/url-state"

const SERIES = ["output", "input", "cacheRead"] as const
type Series = (typeof SERIES)[number]
type Point = { bucket: string } & Record<Series, number>

export function TokensChart({ filters }: { filters?: QueryFilter[] }) {
  const [range] = useRange()
  const window = useDateWindow(range)
  const granularity = granularityFor(range)
  const slots = useSlots()
  const metrics = slots.ids(SLOT.seriesTotal, SLOT.seriesOutput, SLOT.seriesCacheRead)
  const slotProblem = slotFailure(slots, metrics)

  const query = useMetrics(
    metrics && window
      ? {
          metrics,
          groupBy: null,
          filters,
          timeDimension: { granularity, start: window.start, end: window.end },
          limit: 500,
        }
      : null
  )

  const config: ChartConfig = {
    output: { label: slots.entry(SLOT.seriesOutput)?.name ?? "Output", color: "var(--chart-1)" },
    input: { label: "Input tokens", color: "var(--chart-2)" },
    cacheRead: {
      label: slots.entry(SLOT.seriesCacheRead)?.name ?? "Cache read",
      color: "var(--chart-3)",
    },
  }

  const totalId = slots.id(SLOT.seriesTotal)
  const outputId = slots.id(SLOT.seriesOutput)
  const cacheReadId = slots.id(SLOT.seriesCacheRead)

  const byBucket = new Map<string, Point>()
  for (const row of query.data?.rows ?? []) {
    const bucket = typeof row.ts === "string" ? row.ts : null
    if (!bucket) continue
    const total = valueOf(row, totalId) ?? 0
    const output = valueOf(row, outputId) ?? 0
    byBucket.set(bucket, {
      bucket,
      output,
      input: Math.max(0, total - output),
      cacheRead: valueOf(row, cacheReadId) ?? 0,
    })
  }
  // Zero-fill: the API omits buckets with no rows, which would otherwise draw
  // as a straight line across a gap in activity.
  const data: Point[] = (window === null ? [] : bucketsIn(window, granularity)).map(
    (bucket) => byBucket.get(bucket) ?? { bucket, output: 0, input: 0, cacheRead: 0 }
  )

  const totals = data.map((d) => d.output + d.input + d.cacheRead)
  const hasData = totals.some((t) => t > 0)
  const cadence = { hour: "hourly", day: "daily", week: "weekly", month: "monthly" }[granularity]
  // Seeding the reduction with 0 would report a minimum of 0 for every series
  // that never dips there; the summary only renders when hasData, so the
  // spread has at least one element.
  const summary = `Tokens over time: ${data.length} ${cadence} values from ${formatCompact(
    hasData ? Math.min(...totals) : 0
  )} to ${formatCompact(hasData ? Math.max(...totals) : 0)}`

  return (
    <Card data-slot="tokens-chart">
      <CardHeader>
        <CardTitle>Tokens over time</CardTitle>
        <CardDescription>
          Stacked by kind, bucketed by {granularity}. Cache reads counted separately.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {slotProblem ? (
          <PanelError error={slotProblem} onRetry={slots.refetch} />
        ) : query.isPending || slots.isLoading ? (
          <PanelSkeleton rows={6} />
        ) : query.isError ? (
          <PanelError error={query.error} onRetry={() => void query.refetch()} />
        ) : !hasData ? (
          <PanelEmpty title="No token usage in this period." />
        ) : (
          <ChartContainer config={config} className="aspect-auto h-64 w-full" aria-label={summary}>
            <AreaChart data={data} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="bucket"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={24}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={48}
                tickFormatter={(value: number) => formatCompact(value)}
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    formatter={(value, name) => (
                      <span className="flex w-full justify-between gap-3 tabular-nums">
                        <span>{config[name as Series]?.label ?? name}</span>
                        <span>{formatCompact(Number(value))}</span>
                      </span>
                    )}
                  />
                }
              />
              <ChartLegend content={<ChartLegendContent />} />
              {SERIES.map((series) => (
                <Area
                  key={series}
                  dataKey={series}
                  type="monotone"
                  stackId="tokens"
                  stroke={`var(--color-${series})`}
                  fill={`var(--color-${series})`}
                  fillOpacity={0.3}
                />
              ))}
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  )
}
