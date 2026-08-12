// One palette for shapes and tool categories (01-domain.md). Class names are
// written out in full because Tailwind scans source text — a template string
// like `bg-chart-${n}` compiles to nothing.
//
// Marks carry the color; text stays in ink. Yellow and aqua sit under 3:1 on
// the light surface, so colored label text would be unreadable there — the
// dataviz relief rule (DECISIONS 2026-08-12).

export interface Swatch {
  /** Small colored mark that carries the identity. */
  dot: string
  /** Tinted surface for chips and bars. */
  fill: string
}

const CHART: Record<1 | 2 | 3 | 4 | 5, Swatch> = {
  1: { dot: "bg-chart-1", fill: "bg-chart-1/20" },
  2: { dot: "bg-chart-2", fill: "bg-chart-2/20" },
  3: { dot: "bg-chart-3", fill: "bg-chart-3/20" },
  4: { dot: "bg-chart-4", fill: "bg-chart-4/20" },
  5: { dot: "bg-chart-5", fill: "bg-chart-5/20" },
}

const MUTED: Swatch = { dot: "bg-muted-foreground", fill: "bg-muted" }
const DANGER: Swatch = { dot: "bg-destructive", fill: "bg-destructive/20" }

const SHAPES: Record<string, Swatch> = {
  delegation: CHART[4],
  "one-shot": CHART[2],
  thrash: DANGER,
  "correction-loop": CHART[5],
  "explore-heavy": CHART[3],
  "hand-holding": CHART[1],
  other: MUTED,
}

/** Tooltip copy, from the classifier rules in 01-domain.md §Session shapes. */
export const SHAPE_DEFINITIONS: Record<string, string> = {
  delegation: "Launched subagents — Agent, Task, or Workflow calls.",
  "one-shot": "One turn, at least one tool call, no tool errors.",
  thrash: "Repeated edits to the same file in a turn, or a high tool error rate.",
  "correction-loop": "Three or more turns with quick follow-up prompts.",
  "explore-heavy": "Mostly reading: Read, Grep, Glob, and search calls.",
  "hand-holding": "Many turns, few tool calls each.",
  other: "No shape rule matched.",
}

const CATEGORIES: Record<string, Swatch> = {
  read: CHART[2],
  write: CHART[1],
  execute: CHART[3],
  delegate: CHART[4],
  other: CHART[5],
}

export function shapeSwatch(shape: string | null | undefined): Swatch {
  return (shape && SHAPES[shape]) || MUTED
}

export function categorySwatch(category: string | null | undefined): Swatch {
  return (category && CATEGORIES[category]) || CATEGORIES.other
}

export function shapeLabel(shape: string | null | undefined): string {
  return shape ?? "unclassified"
}
