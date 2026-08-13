// The live plane. GET /api/stream is SSE carrying watermark versions, and a
// version step means "every cached answer just became stale" — the same fact
// the server's own cache key encodes. So this hook does not carry data; it
// invalidates, and TanStack refetches through the endpoints that already
// exist. The live view can therefore never disagree with a manual reload.
//
// EventSource, not fetch+ReadableStream, precisely because the frames are tiny
// and GET-shaped: EventSource brings automatic reconnect with backoff, which
// hand-rolled streaming does not, and nothing here needs a request body.
//
// The predicate is a DENY-list, and that direction is the point: a query added
// tomorrow is live by default, and only a deliberate exclusion opts out. An
// allow-list would leave every future hook silently frozen with nothing to
// notice — the same shape as the opt-in guard that let `/mcp` ship unlimited.
// Each exclusion states why, and hooks.ts is where the claim is checked.
import { useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"

/** Prefixes a watermark step must NOT invalidate. Reasons, not preferences:
 *  catalog/features  staleTime Infinity — static per deploy.
 *  earliest-session  staleTime Infinity by design ("cached for the session");
 *                    invalidating it would fight that intent every sweep.
 *  ingest-status     owns its own refetchInterval and renders the freshness
 *                    line. It must keep working when the stream is down, or
 *                    "the stream died" and "ingest died" look identical. */
export const NOT_LIVE = new Set(["catalog", "features", "earliest-session", "ingest-status"])

export type LiveState = "connecting" | "live" | "down"

export interface Live {
  state: LiveState
  /** Latest version seen, or null before the first frame. */
  version: number | null
}

export function useLiveStream(enabled = true): Live {
  const client = useQueryClient()
  // Availability is decided at first render, not inside the effect: setting
  // state synchronously in an effect cascades renders (and the lint rule that
  // catches it is an error here, not a warning). jsdom and any non-browser
  // renderer land in "down", which is the honest state for them.
  const supported = typeof EventSource !== "undefined"
  const active = enabled && supported
  const [state, setState] = useState<LiveState>(active ? "connecting" : "down")
  const [version, setVersion] = useState<number | null>(null)
  // The greeting frame reports the CURRENT version, which is usually the one
  // the page already rendered. Invalidating on it would make every mount
  // refetch everything — so the first version is recorded, not acted on.
  const seen = useRef<number | null>(null)

  useEffect(() => {
    if (!active) return

    const source = new EventSource("/api/stream")

    source.onopen = () => setState("live")

    source.onmessage = (event: MessageEvent<string>) => {
      setState("live")
      let next: number
      try {
        next = (JSON.parse(event.data) as { watermarkVersion: number }).watermarkVersion
      } catch {
        return // a frame we cannot read is not a reason to tear down the stream
      }
      if (!Number.isFinite(next)) return
      setVersion(next)
      const previous = seen.current
      seen.current = next
      if (previous === null || next === previous) return

      client.invalidateQueries({
        predicate: (query) => !NOT_LIVE.has(String(query.queryKey[0])),
      })
    }

    // EventSource reconnects on its own; this only surfaces the gap so the UI
    // can say so rather than silently showing stale numbers as if they were live.
    source.onerror = () => setState("down")

    return () => source.close()
  }, [client, active])

  return { state, version }
}
