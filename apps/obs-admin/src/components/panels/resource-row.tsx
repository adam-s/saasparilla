// Section 4: the resource row — pool, process, ingest (05-obs-admin.md §4).
import { latestValue } from "@/prom/client"
import { useInstant } from "@/prom/hooks"
import { INGEST_SERIES, POOL_SERIES, POOL_WAITING, PROCESS_SERIES } from "@/prom/queries"
import { SeriesPanel } from "./series-panel"

function PoolPanel() {
  const waiting = useInstant(POOL_WAITING)
  const queued = waiting.data === undefined ? null : latestValue(waiting.data)
  const saturated = queued !== null && queued > 0

  return (
    <SeriesPanel
      slot="pool-panel"
      title="Postgres pool"
      description="Connections held, idle, and queued."
      series={POOL_SERIES}
      kind="area"
      emptyText="No pool samples in this window — is the API running?"
      tone={saturated ? "destructive" : "default"}
      caption={
        saturated
          ? "Requests are queueing for a connection: the pool is the bottleneck, not the query."
          : undefined
      }
    />
  )
}

function ProcessPanel() {
  return (
    <SeriesPanel
      slot="process-panel"
      title="Process"
      description="Resident memory and heap in use."
      series={PROCESS_SERIES}
      kind="line"
      unit="bytes"
      emptyText="No process samples in this window."
    />
  )
}

function IngestPanel() {
  return (
    <SeriesPanel
      slot="ingest-panel"
      title="Ingest"
      description="Sessions upserted, and records the parser did not recognise."
      series={INGEST_SERIES}
      kind="line"
      emptyText="No ingest samples in this window."
      caption="A rising unrecognized line means Claude Code schema drift — re-verify IMPLEMENTATION §2.1."
    />
  )
}

export function ResourceRow() {
  return (
    <section className="grid gap-4 lg:grid-cols-3" data-slot="resource-row">
      <PoolPanel />
      <ProcessPanel />
      <IngestPanel />
    </section>
  )
}
