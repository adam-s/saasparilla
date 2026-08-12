// Global time range (04-web-app.md): a segmented control mirrored into ?range.
import { RANGE_KEYS, rangeLabel, type RangeKey } from "@/api/range"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

export function RangePicker({
  range,
  onChange,
}: {
  range: RangeKey
  onChange: (next: RangeKey) => void
}) {
  return (
    <ToggleGroup
      type="single"
      size="sm"
      variant="outline"
      value={range}
      onValueChange={(next) => next && onChange(next as RangeKey)}
      aria-label="Time range"
    >
      {RANGE_KEYS.map((key) => (
        <ToggleGroupItem
          key={key}
          value={key}
          aria-label={key === "all" ? "All time" : `Last ${rangeLabel(key)}`}
        >
          {rangeLabel(key)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
