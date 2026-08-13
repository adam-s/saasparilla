// TanStack Query wrappers. The window's `end` is part of every key, so one
// tick of the clock refetches the whole page at once and a paused dashboard
// simply stops minting new keys — no per-panel intervals to keep in sync.
import { useQuery } from "@tanstack/react-query"
import { instant, labelValues, range, type Series } from "./client"
import { useObsWindow } from "@/state"

export interface BudgetsResponse {
  values: Record<string, number>
  loadedAt: string | null
}

export function useInstant(query: string, enabled = true) {
  const { end } = useObsWindow()
  return useQuery<Series[]>({
    queryKey: ["instant", query, end],
    queryFn: () => instant(query),
    enabled,
  })
}

export function useRange(query: string, enabled = true) {
  const { start, end, step } = useObsWindow()
  return useQuery<Series[]>({
    queryKey: ["range", query, start, end, step],
    queryFn: () => range(query, { start, end, step }),
    enabled,
  })
}

/** Several expressions over one window — one hook call per panel, in order. */
export function useRanges(queries: string[], enabled = true) {
  const { start, end, step } = useObsWindow()
  return useQuery<Series[][]>({
    queryKey: ["ranges", queries, start, end, step],
    queryFn: () => Promise.all(queries.map((q) => range(q, { start, end, step }))),
    enabled,
  })
}

export function useLabelValues(label: string) {
  const { end } = useObsWindow()
  return useQuery<string[]>({
    queryKey: ["labels", label, end],
    queryFn: () => labelValues(label),
  })
}

/**
 * The budgets file, via the API. Separate from every Prometheus call on
 * purpose: the API being down must take out the budgets board and nothing
 * else (05-obs-admin.md, failure states).
 */
export function useBudgets() {
  return useQuery<BudgetsResponse>({
    queryKey: ["budgets"],
    staleTime: 60_000,
    queryFn: async () => {
      const res = await fetch("/api/perf/budgets").catch(() => {
        throw new Error("Can't reach the API on :3001 — the budget file is served by it.")
      })
      if (!res.ok) throw new Error(`The API answered ${res.status} for /perf/budgets.`)
      const body = (await res.json()) as Record<string, unknown>
      const values: Record<string, number> = {}
      for (const [key, value] of Object.entries(body))
        if (typeof value === "number") values[key] = value
      return { values, loadedAt: typeof body.loadedAt === "string" ? body.loadedAt : null }
    },
  })
}
