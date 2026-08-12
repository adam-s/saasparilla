// Dashboard slots. The web app names slots; the server (metrics.catalog.ts)
// decides which metric fills each one, so no metric id is ever a literal here —
// 06-verification.md greps dist/ for one as the tripwire.
import { useMemo } from "react"
import { useCatalog } from "./hooks"
import type { CatalogEntry } from "./types"

export const SLOT = {
  kpiTokens: "kpi.tokens",
  kpiCost: "kpi.cost",
  kpiSessions: "kpi.sessions",
  kpiFocus: "kpi.focus",
  seriesTotal: "series.tokensTotal",
  seriesOutput: "series.tokensOutput",
  seriesCacheRead: "series.tokensCacheRead",
  panelTools: "panel.tools",
  panelToolErrors: "panel.toolErrors",
  panelShapes: "panel.shapes",
} as const

export type Slot = (typeof SLOT)[keyof typeof SLOT]

export interface SlotResolver {
  /** Metric id for a slot; undefined until the catalog loads. */
  id: (slot: Slot) => string | undefined
  /** Catalog entry (name, unit, tooltip text) for a slot. */
  entry: (slot: Slot) => CatalogEntry | undefined
  /** Metric ids for several slots, or null if any is still unknown. */
  ids: (...slots: Slot[]) => string[] | null
  isLoading: boolean
  error: unknown
  refetch: () => void
}

export function useSlots(): SlotResolver {
  const catalog = useCatalog()
  // Destructured so the memo depends on values, not on the query result object
  // — that object is a new identity every render, which memoizes nothing.
  const { data, isLoading, error, refetch } = catalog

  return useMemo(() => {
    const byId = new Map((data?.metrics ?? []).map((m) => [m.id, m]))
    const id = (slot: Slot) => data?.roles[slot]
    const ids = (...slots: Slot[]) => {
      const resolved = slots.map(id)
      return resolved.every((value): value is string => value !== undefined) ? resolved : null
    }
    return {
      id,
      ids,
      entry: (slot: Slot) => {
        const metricId = id(slot)
        return metricId === undefined ? undefined : byId.get(metricId)
      },
      isLoading,
      error,
      refetch: () => void refetch(),
    }
  }, [data, isLoading, error, refetch])
}

/**
 * Why a panel cannot ask for its data yet, or null if it can. Two failures look
 * identical from a panel's side and both park its query forever: the catalog
 * request failed, or it succeeded without the slot this panel needs. Neither
 * may render as a skeleton that never resolves.
 */
export function slotFailure(slots: SlotResolver, ids: string[] | null): Error | null {
  if (slots.error) return slots.error instanceof Error ? slots.error : new Error(String(slots.error))
  if (!slots.isLoading && ids === null)
    return new Error(
      "The metric catalog doesn't say which metric fills this panel. Check GET /metadata/metrics."
    )
  return null
}

/** Reads a metric value out of a /query row without knowing the metric id. */
export function valueOf(
  row: Record<string, unknown> | undefined,
  metricId: string | undefined
): number | null {
  if (!row || metricId === undefined) return null
  const value = row[metricId]
  return typeof value === "number" ? value : null
}
