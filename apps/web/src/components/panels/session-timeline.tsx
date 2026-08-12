// The session timeline: one row per turn, tool calls as chips in start order.
// Rows are NOT time-proportional — turn durations span orders of magnitude, so
// a proportional layout renders most turns as invisible slivers. Rejected
// deliberately; this note is the reason.
import { useRef } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { formatCompact } from "core"
import type { ToolCall, Turn } from "@/api/types"
import { categorySwatch } from "@/lib/palette"

/** Beyond this many turns the list is windowed (a 1k-turn session must scroll). */
const VIRTUALIZE_ABOVE = 100
const ESTIMATED_ROW_PX = 96

function timeOf(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? "--:--"
    : date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })
}

function ToolChip({ call }: { call: ToolCall }) {
  const swatch = categorySwatch(call.category)
  const duration = call.durationMs === null ? null : `${(call.durationMs / 1000).toFixed(1)}s`
  const label = `${call.name}${duration ? `, ${duration}` : ""}, ${call.category}${
    call.isError ? ", errored" : ""
  }`
  return (
    // A Tooltip needs a focusable trigger, and a 400-chip turn would mount 400
    // of them; a <button> with the category as its title keeps the chip
    // keyboard-reachable and screen-reader-complete at that price.
    <button
      type="button"
      aria-label={label}
      className={`focus-visible:ring-ring inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs focus-visible:ring-2 focus-visible:outline-none ${swatch.fill} ${
        call.isError ? "ring-destructive ring-1" : ""
      }`}
      title={label}
    >
      {call.isError ? <span aria-hidden="true">⚠</span> : null}
      {duration ? `${call.name} · ${duration}` : call.name}
    </button>
  )
}

function TurnRow({ turn }: { turn: Turn }) {
  return (
    <div className="flex gap-4 border-b py-3">
      <div className="text-muted-foreground w-24 shrink-0 text-xs tabular-nums">
        <div className="text-foreground font-medium">#{turn.idx + 1}</div>
        <div>{timeOf(turn.startedAt)}</div>
        <div>{formatCompact(turn.promptChars)} chars</div>
      </div>
      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
        {turn.toolCalls.length === 0 ? (
          <span className="text-muted-foreground text-xs">(no tools)</span>
        ) : (
          turn.toolCalls.map((call) => <ToolChip key={call.id} call={call} />)
        )}
      </div>
      <div className="text-muted-foreground w-32 shrink-0 text-right text-xs tabular-nums">
        in {formatCompact(turn.tokens.input)} / out {formatCompact(turn.tokens.output)}
      </div>
    </div>
  )
}

export function SessionTimeline({ turns }: { turns: Turn[] }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const virtualize = turns.length > VIRTUALIZE_ABOVE

  const virtualizer = useVirtualizer({
    count: turns.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ESTIMATED_ROW_PX,
    overscan: 8,
    enabled: virtualize,
    // A starting viewport so the first paint (and jsdom, which has no layout)
    // renders rows; the real measurement replaces it immediately.
    initialRect: { width: 800, height: 600 },
  })

  if (!virtualize)
    return (
      <div data-slot="timeline">
        {turns.map((turn) => (
          <TurnRow key={turn.idx} turn={turn} />
        ))}
      </div>
    )

  return (
    <div ref={scrollRef} className="h-timeline overflow-y-auto" data-slot="timeline">
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => (
          <div
            key={item.key}
            ref={virtualizer.measureElement}
            data-index={item.index}
            className="absolute top-0 left-0 w-full"
            style={{ transform: `translateY(${item.start}px)` }}
          >
            <TurnRow turn={turns[item.index]} />
          </div>
        ))}
      </div>
    </div>
  )
}
