// Route "/sessions" — the full table with its filter bar (04-web-app.md).
// Every filter is a URL param, so a filtered view is a shareable link.
import { useEffect, useState } from "react"
import { useSearchParams } from "react-router"
import { useDateWindow, useFeatures, useMetrics, useTimezoneError } from "@/api/hooks"
import { SLOT, useSlots, valueOf } from "@/api/slots"
import type { QueryFilter } from "@/api/types"
import { SessionsTable } from "@/components/panels/sessions-table"
import { PanelError, PanelSkeleton } from "@/components/states"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { SHAPE_DEFINITIONS } from "@/lib/palette"
import { useRange } from "@/lib/url-state"

const PAGE_SIZE = 50
const DEFAULT_SORT = "-started_at"
const ANY = "any"
const SEARCH_DEBOUNCE_MS = 300

export function SessionsPage() {
  const [params, setParams] = useSearchParams()
  const [range] = useRange()
  const window = useDateWindow(range)
  const features = useFeatures()
  const tzError = useTimezoneError()
  const slots = useSlots()

  const shape = params.get("shape") ?? ""
  const model = params.get("model") ?? ""
  const q = params.get("q") ?? ""
  const sort = params.get("sort") ?? DEFAULT_SORT

  const set = (key: string, value: string) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        if (value) next.set(key, value)
        else next.delete(key)
        return next
      },
      { replace: true }
    )

  // Typing shouldn't fire a request per keystroke, but the URL must still end
  // up holding the query the user sees results for.
  const [draft, setDraft] = useState(q)
  const [syncedQ, setSyncedQ] = useState(q)
  // Adjusting state during render (React's documented pattern) rather than in an
  // effect: a "Clear filters" click must reset the box without a second paint.
  if (q !== syncedQ) {
    setSyncedQ(q)
    setDraft(q)
  }
  useEffect(() => {
    if (draft === q) return
    const id = setTimeout(() => set("q", draft), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft])

  const filters: QueryFilter[] = []
  if (shape) filters.push({ field: "session.shape", op: "EQ", value: shape })
  if (model) filters.push({ field: "session.model", op: "EQ", value: model })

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

  // Model options come from the data itself: whatever ran in this range.
  const models = useMetrics(
    countMetric && window
      ? {
          metrics: [countMetric],
          groupBy: "model",
          timeDimension: { granularity: null, start: window.start, end: window.end },
          limit: 100,
        }
      : null
  )

  const total = valueOf(count.data?.rows[0], countMetric)
  const hasFilters = Boolean(shape || model || q)
  const clearFilters = () =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        for (const key of ["shape", "model", "q"]) next.delete(key)
        return next
      },
      { replace: true }
    )

  // The table and every filter above it are scoped to a window of days in the
  // SERVER's calendar; nothing here is meaningful until that calendar is known
  // — and once we know it is never coming, that is an error, not a skeleton.
  if (tzError) return <PanelError error={tzError} onRetry={features.refetch} />
  if (window === null) return <PanelSkeleton rows={10} />

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Search titles"
          className="max-w-64"
          aria-label="Search session titles"
        />
        <Select value={shape || ANY} onValueChange={(value) => set("shape", value === ANY ? "" : value)}>
          <SelectTrigger className="w-44" aria-label="Filter by shape">
            <SelectValue placeholder="Any shape" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Any shape</SelectItem>
            {Object.keys(SHAPE_DEFINITIONS).map((value) => (
              <SelectItem key={value} value={value}>
                {value}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={model || ANY} onValueChange={(value) => set("model", value === ANY ? "" : value)}>
          <SelectTrigger className="w-56" aria-label="Filter by model">
            <SelectValue placeholder="Any model" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Any model</SelectItem>
            {(models.data?.rows ?? []).map((row) => (
              <SelectItem key={String(row.group)} value={String(row.group)}>
                {String(row.group)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {hasFilters ? (
          <Button variant="ghost" onClick={clearFilters}>
            Clear filters
          </Button>
        ) : null}
        <p className="text-muted-foreground ml-auto text-sm tabular-nums">
          {/* A row count is an exact quantity, so it is never compacted. The
              title search is a SQL LIKE on the list endpoint and /query has no
              equivalent filter, so the caption drops the total while searching. */}
          {q
            ? "filtered by title"
            : total === null
              ? "counting…"
              : `${total.toLocaleString()} sessions`}
        </p>
      </div>

      <SessionsTable
        params={{
          limit: PAGE_SIZE,
          sort,
          shape: shape || undefined,
          model: model || undefined,
          q: q || undefined,
          start: window.start,
          end: window.end,
        }}
        sort={sort}
        onSort={(next) => set("sort", next)}
        onClearFilters={hasFilters ? clearFilters : undefined}
        infinite
      />
    </>
  )
}
