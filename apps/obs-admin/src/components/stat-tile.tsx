// Section 1: one stat tile — label, big value, 30-sample sparkline, and a
// status ring driven by thresholds (05-obs-admin.md §1).
//
// The tile has three visual states and they are NOT the same: ok (border),
// warn (chart-5), breach (destructive). "No data" is a fourth and gets the
// muted treatment plus an explicit caption — never a zero in the ok state.
import { Sparkline } from "@/components/sparkline"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { formatValue, type Unit } from "@/lib/format"
import { sparklineValues, statusFor, type TileStatus } from "@/lib/series"
import { latestValue } from "@/prom/client"
import { useInstant, useRange } from "@/prom/hooks"
import type { TileSpec } from "@/prom/queries"

const RING: Record<TileStatus, string> = {
  ok: "border-border",
  warn: "border-chart-5",
  breach: "border-destructive",
  nodata: "border-border border-dashed",
}

export function StatTile({ tile }: { tile: TileSpec }) {
  const current = useInstant(tile.query)
  const history = useRange(tile.query)

  const value = current.data === undefined ? null : latestValue(current.data)
  const status = current.isPending ? "nodata" : statusFor(value, tile)
  const unit: Unit = tile.unit === "rps" ? "rps" : tile.unit

  return (
    <Card className={`gap-2 border-2 py-4 ${RING[status]}`} data-slot="stat-tile" data-status={status}>
      <CardContent className="px-4">
        <Tooltip>
          <TooltipTrigger asChild>
            <p className="text-muted-foreground text-xs font-medium">{tile.label}</p>
          </TooltipTrigger>
          <TooltipContent>
            <p className="max-w-xs">{tile.help}</p>
            <p className="text-muted-foreground mt-1 font-mono text-xs">{tile.query}</p>
          </TooltipContent>
        </Tooltip>

        {current.isPending ? (
          <Skeleton className="mt-2 h-8 w-24" data-slot="tile-skeleton" />
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <p
                className="mt-1 font-mono text-2xl tabular-nums"
                data-slot="tile-value"
                data-value={value === null ? "" : String(value)}
              >
                {formatValue(value, unit)}
              </p>
            </TooltipTrigger>
            {value === null ? (
              <TooltipContent>
                <p>No traffic in window — the query returned no series.</p>
              </TooltipContent>
            ) : null}
          </Tooltip>
        )}

        <div className="mt-2">
          <Sparkline values={sparklineValues(history.data ?? [])} label={tile.label} />
        </div>
      </CardContent>
    </Card>
  )
}
