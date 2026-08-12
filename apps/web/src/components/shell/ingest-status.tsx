// Sidebar footer: how fresh the data is. The age is measured from the newest
// session's own timestamp, NOT from when this tab loaded — a page opened
// against an ingest that stopped hours ago must not read "Synced 0s ago".
import { useEffect, useState } from "react"
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react"
import { useLatestActivity } from "@/api/hooks"

const POLL_MS = 15_000
const TICK_MS = 5_000
const STALE_MS = 5 * 60_000

function age(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

export function IngestStatus() {
  const latest = useLatestActivity(POLL_MS)

  // A clock in state, so render stays pure; the tick only re-reads the wall
  // clock, the freshness itself comes from the server's timestamp.
  const [now, setNow] = useState(0)
  useEffect(() => {
    // The first read is scheduled like every later one, so the effect body
    // itself never calls setState (react-hooks/set-state-in-effect).
    const tick = () => setNow(Date.now())
    const first = setTimeout(tick, 0)
    const id = setInterval(tick, TICK_MS)
    return () => {
      clearTimeout(first)
      clearInterval(id)
    }
  }, [])

  if (latest.isError)
    return (
      <p className="text-muted-foreground flex items-center gap-2 px-2 text-xs">
        <CircleAlertIcon className="size-3.5" />
        <span>API unreachable</span>
      </p>
    )

  if (latest.isPending || !latest.data || now === 0)
    return (
      <p className="text-muted-foreground flex items-center gap-2 px-2 text-xs">
        <CircleCheckIcon className="size-3.5" />
        <span>Checking ingest…</span>
      </p>
    )

  const elapsed = now - Date.parse(latest.data)
  const stale = elapsed > STALE_MS

  return (
    <p
      className={`flex items-center gap-2 px-2 text-xs ${stale ? "text-destructive" : "text-muted-foreground"}`}
      data-slot="ingest-status"
    >
      {stale ? <CircleAlertIcon className="size-3.5" /> : <CircleCheckIcon className="size-3.5" />}
      <span>{stale ? "Ingest stale (>5 min)" : `Synced ${age(elapsed)} ago`}</span>
    </p>
  )
}
