// The shared hand-drawn sparkline: one polyline plus an area fill, no chart
// library (observability.md §3 — same geometry idea as the main app's
// FocusTimeSvg). A library here would be 40 kB to draw 30 line segments.
//
// The viewBox is a fixed 100×30 unit box scaled by CSS, so the SVG never needs
// to measure itself — no ResizeObserver, no layout thrash, and it renders the
// same in a test as in the browser.
const WIDTH = 100
const HEIGHT = 30
const SAMPLES = 30

export interface SparklineProps {
  /** Newest last. Fewer than two points draws nothing — a single dot is noise. */
  values: number[]
  label: string
}

export function Sparkline({ values, label }: SparklineProps) {
  const recent = values.slice(-SAMPLES).filter((v) => Number.isFinite(v))
  if (recent.length < 2)
    return <div className="h-8 w-full" data-slot="sparkline-empty" aria-hidden="true" />

  const min = Math.min(...recent)
  const max = Math.max(...recent)
  // A flat series has no range to scale into; draw it down the middle rather
  // than dividing by zero and painting a line along the top edge.
  const span = max - min || 1
  const step = WIDTH / (recent.length - 1)
  const points = recent.map((value, index) => {
    const x = index * step
    const y = HEIGHT - ((value - min) / span) * HEIGHT
    return [x, y] as const
  })

  const line = points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ")
  const area = `0,${HEIGHT} ${line} ${WIDTH},${HEIGHT}`

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      className="text-chart-2 h-8 w-full"
      role="img"
      aria-label={`${label}: ${recent.length} samples over the window`}
      data-slot="sparkline"
    >
      <polygon points={area} className="fill-current opacity-15" />
      <polyline
        points={line}
        className="stroke-current"
        fill="none"
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
    </svg>
  )
}
