// Sidebar footer: how fresh the data is. The signal is the scanner's own
// heartbeat (GET /metadata/ingest → lastScanAt), which distinguishes the three
// states that look identical from the browser: ingest alive but nothing new
// (healthy), ingest dead (stale), API gone (unreachable).
import { useEffect, useState } from "react"
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react"
import { useIngestStatus } from "@/api/hooks"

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

function Line({ tone, text }: { tone: "ok" | "bad" | "muted"; text: string }) {
  return (
    <p
      className={`flex items-center gap-2 px-2 text-xs ${
        tone === "bad" ? "text-destructive" : "text-muted-foreground"
      }`}
      data-slot="ingest-status"
    >
      {tone === "ok" ? (
        <CircleCheckIcon className="size-3.5 shrink-0" />
      ) : (
        <CircleAlertIcon className="size-3.5 shrink-0" />
      )}
      {/* The icon alone carries the state in the 66 px icon rail, where this
          text otherwise ran 9 px past the edge; title keeps it reachable. */}
      <span className="truncate group-data-[collapsible=icon]:hidden" title={text}>
        {text}
      </span>
    </p>
  )
}

export function IngestStatus() {
  const status = useIngestStatus(POLL_MS)

  // A clock in state so render stays pure; the tick only re-reads the wall
  // clock — freshness itself comes from the server's timestamp.
  const [now, setNow] = useState(0)
  useEffect(() => {
    const tick = () => setNow(Date.now())
    const first = setTimeout(tick, 0)
    const id = setInterval(tick, TICK_MS)
    return () => {
      clearTimeout(first)
      clearInterval(id)
    }
  }, [])

  if (status.isError) return <Line tone="muted" text="API unreachable" />
  if (status.isPending || now === 0) return <Line tone="muted" text="Checking ingest…" />
  if (!status.data.lastScanAt) return <Line tone="bad" text="Ingest has never run" />

  const elapsed = now - Date.parse(status.data.lastScanAt)
  if (elapsed > STALE_MS) return <Line tone="bad" text="Ingest stale (>5 min)" />
  return <Line tone="ok" text={`Synced ${age(elapsed)} ago`} />
}
