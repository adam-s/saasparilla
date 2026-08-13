/* eslint-disable react-refresh/only-export-components */
// The one piece of shared state: which window every panel is looking at, and
// whether it is still moving.
//
// The clock ticks in ONE place. If each panel computed its own `now`, two
// panels would answer about two different windows and the reader would have no
// way to tell — which is exactly the failure mode a dashboard exists to avoid.
import * as React from "react"

export const WINDOWS = [
  { id: "15m", label: "15m", seconds: 15 * 60 },
  { id: "1h", label: "1h", seconds: 60 * 60 },
  { id: "6h", label: "6h", seconds: 6 * 60 * 60 },
  { id: "24h", label: "24h", seconds: 24 * 60 * 60 },
] as const

export type WindowId = (typeof WINDOWS)[number]["id"]

export const REFRESH_MS = 15_000
const TARGET_SAMPLES = 120
const MIN_STEP_SECONDS = 5

/** 120 samples across the window, never finer than Prometheus's scrape rate. */
export const stepFor = (seconds: number): number =>
  Math.max(MIN_STEP_SECONDS, Math.round(seconds / TARGET_SAMPLES))

export interface ObsWindow {
  windowId: WindowId
  setWindowId: (id: WindowId) => void
  paused: boolean
  setPaused: (paused: boolean) => void
  /** Unix seconds, frozen between ticks so every panel shares one window. */
  end: number
  start: number
  step: number
  /** PromQL duration literal for the window, e.g. "1h". */
  rangeLiteral: WindowId
  refreshNow: () => void
}

const Context = React.createContext<ObsWindow | undefined>(undefined)

export function ObsWindowProvider({ children }: { children: React.ReactNode }) {
  const [windowId, setWindowId] = React.useState<WindowId>("1h")
  const [paused, setPaused] = React.useState(false)
  const [end, setEnd] = React.useState(() => Math.floor(Date.now() / 1000))

  React.useEffect(() => {
    if (paused) return
    const timer = setInterval(() => setEnd(Math.floor(Date.now() / 1000)), REFRESH_MS)
    return () => clearInterval(timer)
  }, [paused])

  // Changing the window must move the clock too: an hour-old `end` left over
  // from a paused session would render "15m" as fifteen stale minutes.
  const handleWindow = React.useCallback((id: WindowId) => {
    setWindowId(id)
    setEnd(Math.floor(Date.now() / 1000))
  }, [])

  const refreshNow = React.useCallback(() => setEnd(Math.floor(Date.now() / 1000)), [])

  const seconds = WINDOWS.find((w) => w.id === windowId)!.seconds
  const value: ObsWindow = React.useMemo(
    () => ({
      windowId,
      setWindowId: handleWindow,
      paused,
      setPaused,
      end,
      start: end - seconds,
      step: stepFor(seconds),
      rangeLiteral: windowId,
      refreshNow,
    }),
    [windowId, handleWindow, paused, end, seconds, refreshNow]
  )

  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useObsWindow(): ObsWindow {
  const value = React.useContext(Context)
  if (value === undefined) throw new Error("useObsWindow must be used inside ObsWindowProvider")
  return value
}
