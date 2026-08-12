// Route "/s/:sessionId" — one session in full: what it was, what it cost, and
// what happened turn by turn.
import { Link, useParams } from "react-router"
import { ApiError } from "@/api/client"
import { useSession } from "@/api/hooks"
import { formatCompact, formatDuration, formatTimestamp, formatUsd } from "core"
import { PanelError, PanelSkeleton } from "@/components/states"
import { NotFound } from "@/components/shell/route-error"
import { ShapeEvidenceBadge } from "@/components/panels/shape-badge"
import { SessionTimeline } from "@/components/panels/session-timeline"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { useRange, withRange } from "@/lib/url-state"

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="text-lg font-medium tabular-nums">{value}</span>
    </div>
  )
}

export function SessionPage() {
  const { sessionId } = useParams()
  const [range] = useRange()
  const query = useSession(sessionId ?? "")

  if (query.isPending) return <PanelSkeleton rows={8} />
  if (query.isError) {
    const notFound = query.error instanceof ApiError && query.error.status === 404
    if (notFound) return <NotFound message="Session not found." />
    return (
      <PanelError
        error={query.error}
        onRetry={() => void query.refetch()}
        title="Couldn't load this session"
      />
    )
  }

  const { session, turns } = query.data

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl font-semibold">{session.title ?? "Untitled session"}</h1>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <ShapeEvidenceBadge shape={session.shape} evidence={session.shapeEvidence} />
          <Link
            to={withRange(`/p/${encodeURIComponent(session.project.id)}`, range)}
            className="hover:underline"
          >
            {session.project.name}
          </Link>
          <span className="text-muted-foreground">{session.model ?? "unknown model"}</span>
          {session.gitBranch ? (
            <span className="text-muted-foreground">branch {session.gitBranch}</span>
          ) : null}
          <span className="text-muted-foreground">{formatTimestamp(session.startedAt)}</span>
          <span className="text-muted-foreground tabular-nums">
            {formatDuration(session.durationSec)}
          </span>
          {session.sidechainToolCalls > 0 ? (
            <span className="text-muted-foreground tabular-nums">
              + {formatCompact(session.sidechainToolCalls)} subagent tool calls
            </span>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          <Stat label="Input" value={formatCompact(session.tokens.input)} />
          <Stat label="Output" value={formatCompact(session.tokens.output)} />
          <Stat label="Cache read" value={formatCompact(session.tokens.cacheRead)} />
          <Stat label="Cache creation" value={formatCompact(session.tokens.cacheCreation)} />
          <Stat label="Est. cost" value={formatUsd(session.estCostUsd)} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            Timeline
            <span className="text-muted-foreground ml-2 text-sm font-normal tabular-nums">
              {formatCompact(turns.length)} turns
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <SessionTimeline turns={turns} />
        </CardContent>
      </Card>
    </>
  )
}
