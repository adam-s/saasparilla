// Section 3: the pipeline row — queues, Kafka, scrubber (05-obs-admin.md §3).
//
// Two of these three panels watch metrics no producer emits until M6. They
// render their empty state rather than being hidden, because "the scrubber has
// redacted nothing" and "the scrubber does not exist yet" are different
// answers and the panel says which.
import { useInstant } from "@/prom/hooks"
import { latestValue } from "@/prom/client"
import { KAFKA_SERIES, QUEUE_FAILED, QUEUE_SERIES, SCRUBBER_QUERY } from "@/prom/queries"
import { Badge } from "@/components/ui/badge"
import { SeriesPanel } from "./series-panel"

function QueuesPanel() {
  // The failed count drives the panel's tone, so it is read as an instant
  // value: a panel that only turns red once a failure lands mid-window would
  // go green again while the failed jobs are still sitting there.
  const failed = useInstant(QUEUE_FAILED)
  const failedCount = failed.data === undefined ? null : latestValue(failed.data)
  const breached = failedCount !== null && failedCount > 0

  return (
    <SeriesPanel
      slot="queues-panel"
      title="Queues (BullMQ)"
      description="Depth per queue over the window."
      series={QUEUE_SERIES}
      splitBy="queue"
      kind="bar"
      emptyText="No queue samples in this window — is the API running?"
      tone={breached ? "destructive" : "default"}
      caption={
        breached
          ? "Failed jobs are parked in Redis until something retries or drains them; the demo script must end at zero."
          : undefined
      }
    >
      {breached ? (
        <Badge variant="destructive" data-slot="failed-chip">
          {failedCount} failed
        </Badge>
      ) : null}
    </SeriesPanel>
  )
}

function KafkaPanel() {
  const dlt = useInstant("dlt_depth")
  const depth = dlt.data === undefined ? null : latestValue(dlt.data)
  const parked = depth !== null && depth > 0

  return (
    <SeriesPanel
      slot="kafka-panel"
      title="Kafka"
      description="Consumer lag and dead-letter depth."
      series={KAFKA_SERIES}
      splitBy="topic"
      kind="step"
      emptyText="No Kafka metrics yet — the pipeline lands in M6."
      tone={parked ? "destructive" : "default"}
      caption={
        parked ? "Poison messages parked — inspect before replaying." : undefined
      }
    />
  )
}

function ScrubberPanel() {
  return (
    <SeriesPanel
      slot="scrubber-panel"
      title="Scrubber"
      description="Redactions per second by secret type."
      series={[{ key: "redactions", label: "redactions/s", query: SCRUBBER_QUERY }]}
      splitBy="secret_type"
      kind="bar"
      emptyText="No redactions in window (good) — or the scrubber is not running yet."
    />
  )
}

export function PipelineRow() {
  return (
    <section className="grid gap-4 lg:grid-cols-3" data-slot="pipeline-row">
      <QueuesPanel />
      <KafkaPanel />
      <ScrubberPanel />
    </section>
  )
}
