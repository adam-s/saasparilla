// The Overview composition, shared by "/" and "/p/:projectId" — the project
// page is the same dashboard with a DESCENDANT_OF filter on every panel.
import { Link } from "react-router"
import {
  useDateWindow,
  useEarliestDate,
  useFeatures,
  useMetrics,
  useTimezoneError,
} from "@/api/hooks"
import { SLOT, useSlots, valueOf } from "@/api/slots"
import type { QueryFilter, SessionsParams } from "@/api/types"
import { PanelEmpty, PanelError, PanelSkeleton } from "@/components/states"
import { AskPanel } from "@/components/panels/ask-panel"
import { DigestPanel } from "@/components/panels/digest-panel"
import { FocusTimeSvg } from "@/components/panels/focus-time-svg"
import { KpiRow } from "@/components/panels/kpi-row"
import { SessionsTable } from "@/components/panels/sessions-table"
import { ShapesBar } from "@/components/panels/shapes-bar"
import { TokensChart } from "@/components/panels/tokens-chart"
import { TopTools } from "@/components/panels/top-tools"
import { Button } from "@/components/ui/button"
import { Card, CardHeader, CardTitle } from "@/components/ui/card"
import { useRange, withRange } from "@/lib/url-state"

const RECENT_LIMIT = 10

function CopyCommand({ command }: { command: string }) {
  return (
    <div className="flex items-center gap-2">
      <code className="bg-muted rounded-md px-2 py-1 text-sm">{command}</code>
      <Button
        variant="outline"
        size="sm"
        onClick={() => void navigator.clipboard?.writeText(command)}
      >
        Copy
      </Button>
    </div>
  )
}

export function Dashboard({
  filters,
  sessionParams,
}: {
  filters?: QueryFilter[]
  sessionParams?: SessionsParams
}) {
  const [range] = useRange()
  const window = useDateWindow(range)
  const slots = useSlots()
  const features = useFeatures()
  const tzError = useTimezoneError()
  const countMetric = slots.id(SLOT.kpiSessions)

  const count = useMetrics(
    countMetric && window
      ? {
          metrics: [countMetric],
          groupBy: null,
          filters,
          timeDimension: { granularity: null, start: window.start, end: window.end },
        }
      : null
  )
  const sessionsInRange = valueOf(count.data?.rows[0], countMetric)
  const rangeIsEmpty = count.isSuccess && (sessionsInRange ?? 0) === 0
  // Only worth asking "has anything ever been ingested?" once the range is empty.
  const earliest = useEarliestDate(rangeIsEmpty)
  const neverIngested = rangeIsEmpty && earliest.isSuccess && earliest.data === undefined

  const llm = features.data?.llm === true

  // Every panel below is scoped to a date window, and the window is a range of
  // days in the SERVER's calendar — so there is nothing meaningful to draw
  // until that calendar is known. One skeleton beats nine panels each guessing;
  // an ERROR beats a skeleton once we know it is never coming.
  if (tzError) return <PanelError error={tzError} onRetry={features.refetch} />
  if (window === null) return <PanelSkeleton rows={8} />

  return (
    <>
      <KpiRow filters={filters} />

      {neverIngested ? (
        <Card>
          <CardHeader>
            <CardTitle>No sessions ingested yet.</CardTitle>
          </CardHeader>
          <div className="px-6 pb-6">
            <p className="text-muted-foreground mb-3 text-sm">
              Run <code>pnpm ingest</code> to import your Claude Code history.
            </p>
            <CopyCommand command="pnpm ingest" />
          </div>
        </Card>
      ) : rangeIsEmpty ? (
        // Only the data panels collapse (04-web-app.md: panels 2–5). The LLM
        // panels and the sessions link ask about other periods, so removing
        // them here would take away the way out of an empty window.
        <PanelEmpty
          title="No sessions in this period."
          description="Widen the time range, or pick another project."
        />
      ) : (
        <>
          <TokensChart filters={filters} />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <TopTools filters={filters} />
            <ShapesBar filters={filters} />
          </div>
          <FocusTimeSvg filters={filters} />
        </>
      )}

      {!neverIngested ? (
        <>
          {llm ? <DigestPanel /> : null}
          {llm ? <AskPanel /> : null}
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-medium">Recent sessions</h2>
              <Button asChild variant="ghost" size="sm">
                <Link to={withRange("/sessions", range)}>View all →</Link>
              </Button>
            </div>
            <SessionsTable
              params={{
                limit: RECENT_LIMIT,
                start: window.start,
                end: window.end,
                ...sessionParams,
              }}
            />
          </section>
        </>
      ) : null}
    </>
  )
}
