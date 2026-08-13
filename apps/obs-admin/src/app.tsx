// The whole app: one page, no router (05-obs-admin.md §Shell).
//
// The only full-page failure state is Prometheus being unreachable — sections
// 1-4 have no other dependency, and the budgets board owns its own API error.
// A dashboard that white-screens when its data source blinks is worse than no
// dashboard, so the reachability probe is a query like any other, with a retry.
import { useQuery } from "@tanstack/react-query"
import { AlertCircleIcon, PauseIcon, PlayIcon, RefreshCwIcon } from "lucide-react"
import { BudgetsBoard } from "@/components/panels/budgets-board"
import { LatencyChart } from "@/components/panels/latency-chart"
import { PipelineRow } from "@/components/panels/pipeline-row"
import { ResourceRow } from "@/components/panels/resource-row"
import { StatTile } from "@/components/stat-tile"
import { ThemeToggle } from "@/components/theme-toggle"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { instant, PromError } from "@/prom/client"
import { TILES } from "@/prom/queries"
import { REFRESH_MS, useObsWindow, WINDOWS, type WindowId } from "@/state"

function Header() {
  const { windowId, setWindowId, paused, setPaused, refreshNow } = useObsWindow()
  return (
    <header className="border-border bg-background/95 sticky top-0 z-10 border-b backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-6 py-3">
        <h1 className="font-heading mr-auto text-lg font-semibold">saasparilla · obs</h1>

        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={windowId}
          onValueChange={(value: string) => value && setWindowId(value as WindowId)}
          aria-label="Time window"
        >
          {WINDOWS.map((window) => (
            <ToggleGroupItem key={window.id} value={window.id} aria-label={`Last ${window.label}`}>
              {window.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <Button
          variant="outline"
          size="sm"
          onClick={() => setPaused(!paused)}
          aria-label={paused ? "Resume auto-refresh" : "Pause auto-refresh"}
          data-slot="pause-button"
          data-paused={paused}
        >
          {paused ? <PlayIcon /> : <PauseIcon />}
          {paused ? "Paused" : `${REFRESH_MS / 1000}s`}
        </Button>
        <Button variant="ghost" size="icon" onClick={refreshNow} aria-label="Refresh now">
          <RefreshCwIcon />
        </Button>
        <ThemeToggle />
      </div>
    </header>
  )
}

function PrometheusDown({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="mx-auto max-w-3xl p-6" data-slot="prom-unreachable">
      <Alert variant="destructive">
        <AlertCircleIcon />
        <AlertTitle>Prometheus is not reachable at :9090.</AlertTitle>
        <AlertDescription>
          <p>{message} Is the obs stack up?</p>
          <p className="font-mono text-xs">pnpm obs:up</p>
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCwIcon />
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  )
}

export function App() {
  const { end } = useObsWindow()
  // `up` is the cheapest query Prometheus can answer, and its failure mode is
  // the one the full-page state exists for.
  const reachable = useQuery({
    queryKey: ["prom-up", end],
    queryFn: () => instant("up"),
    retry: false,
  })

  if (reachable.isError && (reachable.error as PromError).unreachable === true)
    return (
      <>
        <Header />
        <PrometheusDown
          message={(reachable.error as Error).message}
          onRetry={() => void reachable.refetch()}
        />
      </>
    )

  return (
    <>
      <Header />
      <main className="mx-auto flex max-w-7xl flex-col gap-4 p-6" data-slot="obs-content">
        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6" data-slot="tiles-row">
          {reachable.isPending
            ? TILES.map((tile) => <Skeleton key={tile.id} className="h-32 w-full" />)
            : TILES.map((tile) => <StatTile key={tile.id} tile={tile} />)}
        </section>
        <LatencyChart />
        <PipelineRow />
        <ResourceRow />
        <BudgetsBoard />
      </main>
    </>
  )
}
