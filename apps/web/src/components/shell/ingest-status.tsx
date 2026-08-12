// Sidebar footer: how fresh the data is. `annotations.watermarkVersion` bumps
// whenever ingest commits new rows, so we poll a cheap query and time how long
// the version has been unchanged — over five minutes and ingest is stale.
import { useEffect, useRef, useState } from "react"
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react"
import { useMetrics } from "@/api/hooks"
import { SLOT, useSlots } from "@/api/slots"
import { toDateString } from "@/api/range"

const POLL_MS = 15_000
const TICK_MS = 5_000
const STALE_MS = 5 * 60_000

function age(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m`
}

export function IngestStatus() {
  const slots = useSlots()
  const metric = slots.id(SLOT.kpiSessions)
  const today = toDateString(new Date())
  const probe = metric
    ? {
        metrics: [metric],
        groupBy: null,
        timeDimension: { granularity: null, start: today, end: today },
      }
    : null

  const { data, isError } = useMetrics(probe, { refetchInterval: POLL_MS })
  const version = data?.annotations["watermarkVersion"]

  // The clock lives in state, updated by the tick: reading Date.now() during
  // render would make this component impure (and unstable under re-render).
  const changedAt = useRef(0)
  const [elapsed, setElapsed] = useState(0)

  // Only the ref moves here; the next tick (≤5s) picks the new age up.
  useEffect(() => {
    changedAt.current = Date.now()
  }, [version])

  useEffect(() => {
    const id = setInterval(() => setElapsed(Date.now() - changedAt.current), TICK_MS)
    return () => clearInterval(id)
  }, [])

  if (isError)
    return (
      <p className="text-muted-foreground flex items-center gap-2 px-2 text-xs">
        <CircleAlertIcon className="size-3.5" />
        <span>API unreachable</span>
      </p>
    )

  const stale = elapsed > STALE_MS

  return (
    <p
      className={`flex items-center gap-2 px-2 text-xs ${stale ? "text-destructive" : "text-muted-foreground"}`}
      data-slot="ingest-status"
    >
      {stale ? (
        <CircleAlertIcon className="size-3.5" />
      ) : (
        <CircleCheckIcon className="size-3.5" />
      )}
      <span>{stale ? "Ingest stale (>5 min)" : `Synced ${age(elapsed)} ago`}</span>
    </p>
  )
}
