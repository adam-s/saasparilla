// The sessions table (04-web-app.md §/sessions). TanStack Table v9 owns the
// column model; sorting, filtering and paging are all server-side, so no row
// models beyond core are registered.
import { useEffect, useRef } from "react"
import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon } from "lucide-react"
import { createColumnHelper, tableFeatures, useTable } from "@tanstack/react-table"
import { Link } from "react-router"
import { formatCompact, formatDuration, formatRelative, formatUsd } from "core"
import type { SessionRow, SessionsParams } from "@/api/types"
import { useSessions } from "@/api/hooks"
import { PanelEmpty, PanelError, PanelSkeleton } from "@/components/states"
import { ShapeBadge } from "@/components/panels/shape-badge"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useRange, withRange } from "@/lib/url-state"
import type { RangeKey } from "@/api/range"

const features = tableFeatures({})
const helper = createColumnHelper<typeof features, SessionRow>()
const EMPTY: SessionRow[] = []

/** Column id → the `sort` value 03-api.md accepts. */
const SORT_FIELD: Record<string, string> = {
  started: "started_at",
  duration: "duration",
  tokens: "tokens",
  cost: "cost",
}

function buildColumns(range: RangeKey, now: Date) {
  return helper.columns([
    helper.accessor("startedAt", {
      id: "started",
      header: "Started",
      cell: (info) => (
        <Tooltip>
          <TooltipTrigger className="flex items-center gap-1.5">
            {info.row.original.active ? (
              <span className="bg-chart-3 size-2 rounded-full" role="img" aria-label="Active session" />
            ) : null}
            <span className="tabular-nums">{formatRelative(info.getValue(), now)}</span>
          </TooltipTrigger>
          <TooltipContent>{info.getValue()}</TooltipContent>
        </Tooltip>
      ),
    }),
    helper.accessor("title", {
      id: "title",
      header: "Title",
      cell: (info) => (
        <Link
          to={withRange(`/s/${info.row.original.id}`, range)}
          className="block max-w-64 truncate hover:underline"
          title={info.getValue() ?? undefined}
        >
          {info.getValue() ?? "Untitled session"}
        </Link>
      ),
    }),
    helper.accessor((row) => row.project.name, {
      id: "project",
      header: "Project",
      cell: (info) => (
        <Link
          to={withRange(`/p/${encodeURIComponent(info.row.original.project.id)}`, range)}
          className="block max-w-40 truncate hover:underline"
          title={info.row.original.project.id}
        >
          {info.getValue()}
        </Link>
      ),
    }),
    helper.accessor("durationSec", {
      id: "duration",
      header: "Duration",
      cell: (info) => <span className="tabular-nums">{formatDuration(info.getValue())}</span>,
    }),
    helper.accessor("turnCount", {
      id: "turns",
      header: "Turns",
      cell: (info) => <span className="tabular-nums">{formatCompact(info.getValue())}</span>,
    }),
    helper.accessor((row) => row.tokens.input + row.tokens.output, {
      id: "tokens",
      header: "Tokens",
      cell: (info) => <span className="tabular-nums">{formatCompact(info.getValue())}</span>,
    }),
    helper.accessor("estCostUsd", {
      id: "cost",
      header: "Est. cost",
      cell: (info) => <span className="tabular-nums">{formatUsd(info.getValue())}</span>,
    }),
    helper.accessor("shape", {
      id: "shape",
      header: "Shape",
      cell: (info) => <ShapeBadge shape={info.getValue()} />,
    }),
  ])
}

function SortHeader({
  label,
  field,
  sort,
  onSort,
}: {
  label: string
  field: string
  sort: string
  onSort: (next: string) => void
}) {
  const active = sort === field || sort === `-${field}`
  const descending = sort === `-${field}`
  const Icon = !active ? ChevronsUpDownIcon : descending ? ArrowDownIcon : ArrowUpIcon
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-ml-2 h-8"
      onClick={() => onSort(descending ? field : `-${field}`)}
      aria-label={`Sort by ${label}`}
    >
      {label}
      <Icon className="size-3.5" />
    </Button>
  )
}

export function SessionsTable({
  params,
  sort,
  onSort,
  onClearFilters,
  infinite = false,
}: {
  params: SessionsParams
  sort?: string
  onSort?: (next: string) => void
  /** Given, the empty state offers the way back out of a filtered view. */
  onClearFilters?: () => void
  infinite?: boolean
}) {
  const [range] = useRange()
  const query = useSessions(params)
  const rows = query.data?.pages.flatMap((page) => page.sessions) ?? EMPTY
  const table = useTable({ features, columns: buildColumns(range, new Date()), data: rows })

  const sentinel = useRef<HTMLTableRowElement>(null)
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = query
  useEffect(() => {
    const node = sentinel.current
    if (!infinite || !node || !hasNextPage) return
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && !isFetchingNextPage) void fetchNextPage()
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [infinite, hasNextPage, isFetchingNextPage, fetchNextPage])

  if (query.isPending) return <PanelSkeleton rows={6} />
  if (query.isError)
    return (
      <PanelError
        error={query.error}
        onRetry={() => void query.refetch()}
        title="Couldn't load sessions"
      />
    )
  if (rows.length === 0)
    return (
      <PanelEmpty title="No sessions match.">
        {onClearFilters ? (
          <Button variant="outline" size="sm" onClick={onClearFilters}>
            Clear filters
          </Button>
        ) : null}
      </PanelEmpty>
    )

  return (
    <div className="overflow-x-auto rounded-lg border">
      <Table>
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {group.headers.map((header) => {
                const field = SORT_FIELD[header.column.id]
                return (
                  <TableHead key={header.id}>
                    {field && onSort && sort !== undefined ? (
                      <SortHeader
                        label={String(header.column.columnDef.header)}
                        field={field}
                        sort={sort}
                        onSort={onSort}
                      />
                    ) : (
                      <table.FlexRender header={header} />
                    )}
                  </TableHead>
                )
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => (
            <TableRow key={row.id}>
              {row.getAllCells().map((cell) => (
                <TableCell key={cell.id}>
                  <table.FlexRender cell={cell} />
                </TableCell>
              ))}
            </TableRow>
          ))}
          {infinite && hasNextPage ? (
            <TableRow ref={sentinel}>
              <TableCell colSpan={8} className="text-muted-foreground py-4 text-center text-sm">
                Loading more…
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </div>
  )
}
