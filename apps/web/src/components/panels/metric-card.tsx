// KPI tile: metric name + its catalog tooltip, the big value, and the change
// against the previous period. Everything (name, unit, tooltip text) comes from
// /metadata/metrics — the card knows a slot, never a metric id.
import { InfoIcon } from "lucide-react"
import { EMPTY, formatByUnit, formatDelta } from "core"
import type { CatalogEntry } from "@/api/types"
import { Badge } from "@/components/ui/badge"
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

export function MetricCard({
  entry,
  value,
  previous,
  isLoading,
}: {
  entry: CatalogEntry | undefined
  value: number | null
  previous: number | null
  isLoading: boolean
}) {
  if (isLoading || !entry)
    return (
      <Card data-slot="metric-card">
        <CardHeader>
          <Skeleton className="h-4 w-24" />
          <Skeleton className="mt-2 h-8 w-32" />
        </CardHeader>
      </Card>
    )

  const delta = formatDelta(value, previous)
  // Polarity by unit: spending more money is the bad direction; tokens,
  // sessions and focus time are neutral (01-domain.md §Deltas).
  const worse = entry.unit === "usd" && delta.direction === "up"

  return (
    <Card data-slot="metric-card">
      <CardHeader>
        <CardDescription className="flex items-center gap-1.5">
          {entry.name}
          <Tooltip>
            <TooltipTrigger
              className="text-muted-foreground focus-visible:ring-ring rounded-full focus-visible:ring-2 focus-visible:outline-none"
              aria-label={`What ${entry.name} means`}
            >
              <InfoIcon className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">{entry.description}</TooltipContent>
          </Tooltip>
        </CardDescription>
        <CardTitle className="text-2xl font-semibold tabular-nums">
          {formatByUnit(value, entry.unit)}
        </CardTitle>
        <CardAction>
          {delta.label === EMPTY ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge variant="outline" className="tabular-nums">
                  {EMPTY}
                </Badge>
              </TooltipTrigger>
              <TooltipContent>No data in previous period</TooltipContent>
            </Tooltip>
          ) : (
            <Badge variant={worse ? "destructive" : "outline"} className="tabular-nums">
              {delta.label}
            </Badge>
          )}
        </CardAction>
      </CardHeader>
    </Card>
  )
}
