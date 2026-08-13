// Section 2: p50 / p95 / p99 of the request-duration histogram, one hue at
// three opacities so the eye reads them as one family (05-obs-admin.md §2).
//
// Route filter and log scale are the two questions this chart gets asked:
// "which endpoint is slow" and "is the tail hiding under the median".
import * as React from "react"
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts"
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Toggle } from "@/components/ui/toggle"
import { formatTick, formatTime } from "@/lib/format"
import { toRows } from "@/lib/series"
import { useLabelValues, useRanges } from "@/prom/hooks"
import { latencyQuantile } from "@/prom/queries"

const QUANTILES = [
  { key: "p50", q: 0.5, opacity: 0.4 },
  { key: "p95", q: 0.95, opacity: 0.7 },
  { key: "p99", q: 0.99, opacity: 1 },
]

export function LatencyChart() {
  const [route, setRoute] = React.useState("all")
  const [logScale, setLogScale] = React.useState(false)
  const routes = useLabelValues("route")

  const specs = QUANTILES.map((quantile) => ({
    key: quantile.key,
    label: quantile.key,
    query: latencyQuantile(quantile.q, route),
  }))
  const query = useRanges(specs.map((s) => s.query))
  const { rows, names } = toRows(query.data ?? [], specs)

  const config: ChartConfig = Object.fromEntries(
    QUANTILES.map((quantile) => [
      quantile.key,
      { label: quantile.key, color: `color-mix(in oklab, var(--chart-2) ${quantile.opacity * 100}%, transparent)` },
    ])
  )

  return (
    <Card data-slot="latency-chart">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-2">
          Request latency
          <span className="flex items-center gap-2">
            <Select value={route} onValueChange={setRoute}>
              <SelectTrigger size="sm" className="w-56" aria-label="Route filter">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">all routes</SelectItem>
                {(routes.data ?? []).map((value) => (
                  <SelectItem key={value} value={value}>
                    {value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Toggle
              size="sm"
              variant="outline"
              pressed={logScale}
              onPressedChange={setLogScale}
              aria-label="Logarithmic Y axis"
            >
              log
            </Toggle>
          </span>
        </CardTitle>
        <CardDescription>
          Quantiles over a 5-minute rate — from the histogram, not from sampled requests.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {query.isPending ? (
          <Skeleton className="h-64 w-full" data-slot="panel-skeleton" />
        ) : query.isError ? (
          <Alert variant="destructive" data-slot="panel-error">
            <AlertTitle>Query failed</AlertTitle>
            <AlertDescription>{(query.error as Error).message}</AlertDescription>
          </Alert>
        ) : rows.length === 0 ? (
          <p className="text-muted-foreground py-12 text-center text-sm" data-slot="panel-empty">
            No requests to {route === "all" ? "any route" : route} in this window.
          </p>
        ) : (
          <ChartContainer config={config} className="h-64 w-full">
            <LineChart data={rows}>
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
                width={64}
                // log(0) is -Infinity, so a log axis cannot start at zero;
                // "auto" lets Recharts pick the smallest positive value.
                scale={logScale ? "log" : "auto"}
                domain={logScale ? ["auto", "auto"] : [0, "auto"]}
                allowDataOverflow={logScale}
                tickFormatter={(value: number) => formatTick(value, "seconds")}
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent labelFormatter={(value) => formatTime(Number(value))} />
                }
              />
              <ChartLegend content={<ChartLegendContent />} />
              {names.map((name) => (
                <Line
                  key={name}
                  dataKey={name}
                  stroke={config[name]?.color}
                  dot={false}
                  strokeWidth={2}
                  type="monotone"
                />
              ))}
            </LineChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  )
}
