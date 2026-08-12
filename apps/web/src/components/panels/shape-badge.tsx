// Shape badge: a colored dot for identity plus the shape name, so the signal is
// never color alone. On the session page the badge also opens the classifier's
// evidence — the "why" behind the label.
import { Badge } from "@/components/ui/badge"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { SHAPE_DEFINITIONS, shapeLabel, shapeSwatch } from "@/lib/palette"

export function ShapeBadge({ shape }: { shape: string | null | undefined }) {
  const swatch = shapeSwatch(shape)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant="outline" className="gap-1.5">
          <span className={`size-2 rounded-full ${swatch.dot}`} aria-hidden="true" />
          {shapeLabel(shape)}
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        {SHAPE_DEFINITIONS[shape ?? ""] ?? "This session was never classified."}
      </TooltipContent>
    </Tooltip>
  )
}

export function ShapeEvidenceBadge({
  shape,
  evidence,
}: {
  shape: string | null | undefined
  evidence: string[]
}) {
  const swatch = shapeSwatch(shape)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`Why this session is ${shapeLabel(shape)}`}>
          <Badge variant="outline" className="cursor-pointer gap-1.5">
            <span className={`size-2 rounded-full ${swatch.dot}`} aria-hidden="true" />
            {shapeLabel(shape)}
          </Badge>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80">
        <p className="text-sm font-medium">{SHAPE_DEFINITIONS[shape ?? ""] ?? "Unclassified."}</p>
        {evidence.length > 0 ? (
          <ul className="text-muted-foreground mt-2 flex list-disc flex-col gap-1 pl-4 text-sm">
            {evidence.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground mt-2 text-sm">No evidence recorded.</p>
        )}
      </PopoverContent>
    </Popover>
  )
}
