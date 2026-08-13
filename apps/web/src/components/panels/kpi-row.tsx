// The four KPI cards. Two /query calls — this period and the equal-length one
// before it — feed every card's value and delta.
import { useDateWindow, useMetrics } from "@/api/hooks"
import { previousWindow } from "@/api/range"
import { SLOT, slotFailure, useSlots, valueOf } from "@/api/slots"
import type { QueryFilter, QueryRequest } from "@/api/types"
import { PanelError } from "@/components/states"
import { MetricCard } from "@/components/panels/metric-card"
import { useRange } from "@/lib/url-state"

const CARDS = [SLOT.kpiTokens, SLOT.kpiCost, SLOT.kpiSessions, SLOT.kpiFocus] as const

export function KpiRow({ filters }: { filters?: QueryFilter[] }) {
  const [range] = useRange()
  const window = useDateWindow(range)
  const previous = window === null ? null : previousWindow(range, window)
  const slots = useSlots()
  const metrics = slots.ids(...CARDS)

  const body = (start: string, end: string): QueryRequest => ({
    metrics: metrics!,
    groupBy: null,
    filters,
    timeDimension: { granularity: null, start, end },
  })

  const current = useMetrics(metrics && window ? body(window.start, window.end) : null)
  const prior = useMetrics(metrics && previous ? body(previous.start, previous.end) : null)

  // The catalog names the metrics these cards ask for; without it — or without
  // the slots — the queries never run, so that has to surface here rather than
  // as four permanent skeletons.
  const slotProblem = slotFailure(slots, metrics)
  if (slotProblem)
    return (
      <PanelError
        error={slotProblem}
        onRetry={slots.refetch}
        title="Couldn't load the metric catalog"
      />
    )
  if (current.isError)
    return (
      <PanelError
        error={current.error}
        onRetry={() => void current.refetch()}
        title="Couldn't load the headline numbers"
      />
    )

  const row = current.data?.rows[0]
  const priorRow = prior.data?.rows[0]

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {CARDS.map((slot) => {
        const id = slots.id(slot)
        return (
          <MetricCard
            key={slot}
            entry={slots.entry(slot)}
            value={valueOf(row, id)}
            previous={valueOf(priorRow, id)}
            isLoading={current.isPending || slots.isLoading}
          />
        )
      })}
    </div>
  )
}
