// The chart every section 3/4 panel is made of: N PromQL expressions over the
// selected window, drawn as lines, bars or step lines.
//
// One component instead of six near-identical ones, because the differences
// between those panels are data and copy, not behaviour — and the behaviour
// that DOES matter (loading, error, no-series-at-all) is then written once and
// right once.
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import { Skeleton } from "@/components/ui/skeleton"
import { formatTick, formatTime, type Unit } from "@/lib/format"
import { toRows, type ChartRow } from "@/lib/series"
import { useRanges } from "@/prom/hooks"
import type { PanelSeries } from "@/prom/queries"

const CHART_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
]

export type ChartKind = "line" | "step" | "bar" | "area"

export interface SeriesPanelProps {
  title: string
  description?: string
  series: PanelSeries[]
  /** Label whose values split one expression into several drawn series. */
  splitBy?: string
  kind?: ChartKind
  unit?: Unit
  stacked?: boolean
  /** Shown when every query came back with no series at all. */
  emptyText: string
  /** Persistent caption under the chart — a warning that must not vanish. */
  caption?: string
  tone?: "default" | "destructive"
  slot: string
  children?: React.ReactNode
}

export function SeriesPanel({
  title,
  description,
  series,
  splitBy,
  kind = "line",
  unit = "count",
  stacked = false,
  emptyText,
  caption,
  tone = "default",
  slot,
  children,
}: SeriesPanelProps) {
  const query = useRanges(series.map((s) => s.query))
  const { rows, names } = toRows(query.data ?? [], series, splitBy)

  const config: ChartConfig = Object.fromEntries(
    names.map((name, index) => [
      name,
      { label: name, color: CHART_COLORS[index % CHART_COLORS.length] },
    ])
  )

  return (
    <Card
      className={tone === "destructive" ? "border-destructive bg-destructive/5" : undefined}
      data-slot={slot}
      data-tone={tone}
    >
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          {title}
          {children}
        </CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent>
        {query.isPending ? (
          <Skeleton className="h-40 w-full" data-slot="panel-skeleton" />
        ) : query.isError ? (
          <Alert variant="destructive" data-slot="panel-error">
            <AlertTitle>Query failed</AlertTitle>
            <AlertDescription>{(query.error as Error).message}</AlertDescription>
          </Alert>
        ) : rows.length === 0 ? (
          <p className="text-muted-foreground py-8 text-center text-sm" data-slot="panel-empty">
            {emptyText}
          </p>
        ) : (
          <ChartContainer config={config} className="h-40 w-full">
            {renderChart(kind, rows, names, config, unit, stacked)}
          </ChartContainer>
        )}
        {caption ? (
          <p className="text-muted-foreground mt-3 text-xs" data-slot="panel-caption">
            {caption}
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}

function renderChart(
  kind: ChartKind,
  rows: ChartRow[],
  names: string[],
  config: ChartConfig,
  unit: Unit,
  stacked: boolean
) {
  const axes = (
    <>
      <CartesianGrid vertical={false} />
      <XAxis
        dataKey="t"
        tickLine={false}
        axisLine={false}
        tickMargin={8}
        minTickGap={48}
        tickFormatter={(value: number) => formatTime(value)}
      />
      <YAxis
        tickLine={false}
        axisLine={false}
        width={56}
        tickFormatter={(value: number) => formatTick(value, unit)}
      />
      <ChartTooltip
        content={<ChartTooltipContent labelFormatter={(value) => formatTime(Number(value))} />}
      />
      <ChartLegend content={<ChartLegendContent />} />
    </>
  )

  if (kind === "bar")
    return (
      <BarChart data={rows}>
        {axes}
        {names.map((name) => (
          <Bar
            key={name}
            dataKey={name}
            fill={config[name]?.color}
            stackId={stacked ? "stack" : undefined}
            radius={2}
          />
        ))}
      </BarChart>
    )

  if (kind === "area")
    return (
      <AreaChart data={rows}>
        {axes}
        {names.map((name) => (
          <Area
            key={name}
            dataKey={name}
            stroke={config[name]?.color}
            fill={config[name]?.color}
            fillOpacity={0.2}
            stackId={stacked ? "stack" : undefined}
            type="monotone"
          />
        ))}
      </AreaChart>
    )

  return (
    <LineChart data={rows}>
      {axes}
      {names.map((name) => (
        <Line
          key={name}
          dataKey={name}
          stroke={config[name]?.color}
          dot={false}
          strokeWidth={2}
          // a step line is the honest shape for a depth that jumps between
          // scrapes rather than sliding between them
          type={kind === "step" ? "stepAfter" : "monotone"}
        />
      ))}
    </LineChart>
  )
}
