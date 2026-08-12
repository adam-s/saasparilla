// Display formats (01-domain.md §Display formats). Shared so both web apps
// render a number identically; the em-dash rule ("–", never 0, never blank)
// is the one every dashboard gets wrong.

export const EMPTY = "–";

/** 843 · 12.4K · 1.2M · 3.4B. One decimal, no trailing ".0". */
export function formatCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  const sign = value < 0 ? "-" : "";
  const n = Math.abs(value);
  const units: [number, string][] = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [scale, suffix] of units) {
    if (n >= scale) {
      const scaled = n / scale;
      // One decimal, but 1.0M reads worse than 1M.
      const text = scaled >= 100 ? scaled.toFixed(0) : trimZero(scaled.toFixed(1));
      return `${sign}${text}${suffix}`;
    }
  }
  return `${sign}${Math.round(n)}`;
}

function trimZero(text: string): string {
  return text.endsWith(".0") ? text.slice(0, -2) : text;
}

/** ~$4.83 — the tilde says "estimate". Null → "–", never $0.00. */
export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  return `~$${value.toFixed(2)}`;
}

/** 42s · 12m · 1h 24m · 2d 3h. No seconds once minutes are shown. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return EMPTY;
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** 3.1% from a 0–1 ratio. Null → "–". */
export function formatRatio(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return `${EMPTY}`;
  return `${(value * 100).toFixed(1)}%`;
}

export type DeltaDirection = "up" | "down" | "flat" | "none";

export interface Delta {
  direction: DeltaDirection;
  /** "▲ 12.4%" · "▼ 8.1%" · "–" when there is nothing to compare against. */
  label: string;
}

/** Percent change vs the previous period. No previous data → "–", not 0%. */
export function formatDelta(
  current: number | null | undefined,
  previous: number | null | undefined,
): Delta {
  if (
    current === null ||
    current === undefined ||
    previous === null ||
    previous === undefined ||
    previous === 0 ||
    !Number.isFinite(current) ||
    !Number.isFinite(previous)
  )
    return { direction: "none", label: EMPTY };
  const change = ((current - previous) / Math.abs(previous)) * 100;
  if (Math.abs(change) < 0.05) return { direction: "flat", label: "0.0%" };
  const arrow = change > 0 ? "▲" : "▼";
  return { direction: change > 0 ? "up" : "down", label: `${arrow} ${Math.abs(change).toFixed(1)}%` };
}

/** Aug 12, 14:32 in the browser's zone. */
export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return EMPTY;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return EMPTY;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** "2h ago" for table cells; falls back to the absolute date past a week. */
export function formatRelative(iso: string | null | undefined, now: Date): string {
  if (!iso) return EMPTY;
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return EMPTY;
  const seconds = Math.round((now.getTime() - then.getTime()) / 1000);
  if (seconds < 0) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days <= 7) return `${days}d ago`;
  return formatTimestamp(iso);
}

/** Formats by the catalog's unit so panels stay metric-agnostic. */
export function formatByUnit(value: number | null | undefined, unit: string): string {
  switch (unit) {
    case "usd":
      return formatUsd(value);
    case "seconds":
      return formatDuration(value);
    case "ratio":
      return formatRatio(value);
    case "tokens":
    case "count":
    default:
      return formatCompact(value);
  }
}
