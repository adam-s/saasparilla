// Section 4: the resource row — pool, process, ingest (05-obs-admin.md §4).
import { latestValue } from "@/prom/client"
import { useInstant } from "@/prom/hooks"
import { CPU_SERIES, INGEST_SERIES, POOL_SERIES, POOL_WAITING, PROCESS_SERIES } from "@/prom/queries"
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

function CpuPanel() {
  return (
    <SeriesPanel
      slot="cpu-panel"
      title="CPU"
      description="Cores used (user + system) over a 1-minute rate."
      series={CPU_SERIES}
      kind="line"
      emptyText="No CPU samples in this window."
      caption="Near 1.0 means the event loop's one core is saturated — expect the lag tile to breach next."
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
    <section className="grid gap-4 lg:grid-cols-2 xl:grid-cols-4" data-slot="resource-row">
      <PoolPanel />
      <ProcessPanel />
      <CpuPanel />
      <IngestPanel />
    </section>
  )
}
