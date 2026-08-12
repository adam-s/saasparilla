// The URL is the app's state store (04-web-app.md): the range and every table
// filter live in query params so any view can be linked, reloaded, or shared.
import { useCallback } from "react"
import { useSearchParams } from "react-router"
import { DEFAULT_RANGE, isRangeKey, type RangeKey } from "@/api/range"
import type { RollupMode } from "@/api/types"

export function useRange(): [RangeKey, (next: RangeKey) => void] {
  const [params, setParams] = useSearchParams()
  const raw = params.get("range")
  const range = isRangeKey(raw) ? raw : DEFAULT_RANGE

  const setRange = useCallback(
    (next: RangeKey) => {
      setParams(
        (current) => {
          const updated = new URLSearchParams(current)
          updated.set("range", next)
          return updated
        },
        { replace: true }
      )
    },
    [setParams]
  )

  return [range, setRange]
}

/** Hierarchical vs leaf-only rollup — shared by the Project page and the tree. */
export function useRollupMode(): [RollupMode, (next: RollupMode) => void] {
  const [params, setParams] = useSearchParams()
  const raw = params.get("rollup")
  const mode: RollupMode = raw === "leaf-only" ? "leaf-only" : "hierarchical"

  const setMode = useCallback(
    (next: RollupMode) => {
      setParams(
        (current) => {
          const updated = new URLSearchParams(current)
          if (next === "hierarchical") updated.delete("rollup")
          else updated.set("rollup", next)
          return updated
        },
        { replace: true }
      )
    },
    [setParams]
  )

  return [mode, setMode]
}

/** Carries the current range onto a link so navigation never resets it. */
export function withRange(to: string, range: RangeKey): string {
  const [path, existing] = to.split("?")
  const params = new URLSearchParams(existing)
  params.set("range", range)
  return `${path}?${params.toString()}`
}
