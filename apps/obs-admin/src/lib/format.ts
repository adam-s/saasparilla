// Formatting for values that are allowed to be missing.
//
// Every formatter takes `number | null` and renders null as an em dash. That
// signature is the whole point: a dashboard that types its values as `number`
// forces a 0 somewhere upstream, and "no traffic in the window" then reads as
// "zero errors, all good".

export const DASH = "–"

export type Unit = "rps" | "ratio" | "seconds" | "ms" | "count" | "bytes"

const round = (value: number, digits: number): string =>
  value.toLocaleString(undefined, { maximumFractionDigits: digits })

export function formatValue(value: number | null, unit: Unit): string {
  if (value === null || !Number.isFinite(value)) return DASH
  switch (unit) {
    case "rps":
      return `${round(value, value < 10 ? 2 : 0)}/s`
    case "ratio": {
      // A nonzero ratio must never round to a flat "0%": the budgets board
      // showed "target 0% · current 0% · FAIL" on an error rate of 4e-7,
      // a row that contradicts itself on screen. Below what 3 decimals can
      // show, say so rather than rounding the failure away.
      if (value !== 0 && Math.abs(value) * 100 < 0.001) return value > 0 ? "<0.001%" : ">-0.001%"
      return `${round(value * 100, value < 0.01 ? 3 : 1)}%`
    }
    case "seconds":
      return value < 1 ? `${round(value * 1000, 1)} ms` : `${round(value, 2)} s`
    case "ms":
      return `${round(value, value < 10 ? 2 : 0)} ms`
    case "bytes":
      return formatBytes(value)
    case "count":
      // Counts are usually integers, but a budget like
      // web.dom_nodes.scale_50_to_5k = 1.25 is a RATIO with a count's name —
      // rounding to 0 decimals printed its target as "1".
      return round(value, Number.isInteger(value) ? 0 : 2)
  }
}

function formatBytes(value: number): string {
  const units = ["B", "KB", "MB", "GB"]
  let scaled = value
  let unit = 0
  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024
    unit++
  }
  return `${round(scaled, scaled < 10 ? 2 : 0)} ${units[unit]}`
}

/** Axis ticks: compact, no unit suffix, so the axis stays readable. */
export function formatTick(value: number, unit: Unit): string {
  if (!Number.isFinite(value)) return ""
  if (unit === "bytes") return formatBytes(value)
  if (unit === "ratio") return `${round(value * 100, 1)}%`
  if (unit === "seconds") return value < 1 ? `${round(value * 1000, 0)}ms` : `${round(value, 2)}s`
  return round(value, value < 10 ? 2 : 0)
}

const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" })

export const formatTime = (unixSeconds: number): string => TIME.format(new Date(unixSeconds * 1000))
