// TanStack Query v5 hooks. queryKey IS the request body (TanStack hashes with
// sorted keys, so the key is canonical JSON) — the same shape the server hashes
// for its own cache key. staleTime 30s per 04-web-app.md.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query"
import { api } from "./client"
import type {
  DateWindow,
  RangeKey,
} from "./range"
import { todayIn, windowFor } from "./range"
import type { QueryRequest, RollupMode, SessionsParams } from "./types"

const STALE = 30_000

export function useCatalog() {
  return useQuery({
    queryKey: ["catalog"],
    queryFn: () => api.catalog(),
    staleTime: Infinity, // static per deploy
  })
}

export function useFeatures() {
  return useQuery({
    queryKey: ["features"],
    queryFn: () => api.features(),
    staleTime: Infinity,
  })
}

/** Parks until the window exists — i.e. until the server's timezone is known,
 *  since the window is a range of dates in that calendar. Callers already
 *  render a skeleton on `isPending`, which is what an unresolved zone should
 *  look like. */
export function useProjects(mode: RollupMode, window: DateWindow | null) {
  return useQuery({
    queryKey: ["projects", mode, window?.start, window?.end],
    queryFn: () => {
      if (window === null) throw new Error("useProjects ran with no date window")
      return api.projects(mode, window.start, window.end)
    },
    enabled: window !== null,
    staleTime: STALE,
  })
}

/** `body: null` parks the query until its metric ids are known. */
export function useMetrics(body: QueryRequest | null, options?: { refetchInterval?: number }) {
  return useQuery({
    queryKey: ["query", body],
    queryFn: () => api.query(body!),
    enabled: body !== null,
    staleTime: STALE,
    refetchInterval: options?.refetchInterval,
  })
}

export function useSessions(params: SessionsParams) {
  return useInfiniteQuery({
    queryKey: ["sessions", params],
    queryFn: ({ pageParam }) => api.sessions(params, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    staleTime: STALE,
  })
}

export function useSession(id: string) {
  return useQuery({
    queryKey: ["session", id],
    queryFn: () => api.session(id),
    staleTime: STALE,
    retry: false, // a 404 is an answer, not a blip
  })
}

export function useDigest(enabled: boolean) {
  return useQuery({
    queryKey: ["digest"],
    queryFn: () => api.digest(),
    enabled,
    staleTime: STALE,
  })
}

export function useAsk() {
  return useMutation({ mutationFn: (question: string) => api.ask(question) })
}

/**
 * The ingest heartbeat the sidebar freshness line reports. It must be the
 * scanner's own "I last confirmed the disk state at T" — not tab uptime
 * (a dead ingest read "Synced 0s ago") and not the newest session's age
 * (an idle afternoon read "Ingest stale").
 */
export function useIngestStatus(pollMs: number) {
  return useQuery({
    queryKey: ["ingest-status"],
    queryFn: () => api.ingestStatus(),
    refetchInterval: pollMs,
    staleTime: 0,
  })
}

/** The server's analytics timezone. Every date this app sends is a calendar
 *  date in THIS zone, not the browser's — see api/range.ts. `undefined` until
 *  the flags land, which is why the window below is nullable. */
export function useServerTimezone(): string | undefined {
  return useFeatures().data?.timezone
}

/**
 * The server's calendar could not be loaded — which is NOT the same as "not
 * loaded yet". A panel that spins forever when the API is down is
 * indistinguishable from a slow one, and ui-spec asserts zero skeletons in that
 * state precisely because five dead panels once passed as "still loading".
 */
export function useTimezoneError(): Error | null {
  const features = useFeatures()
  return features.isError ? (features.error as Error) : null
}

/** Oldest session's date, for the "All" range. One row, cached for the session. */
export function useEarliestDate(enabled: boolean) {
  const timezone = useServerTimezone()
  return useQuery({
    queryKey: ["earliest-session", timezone],
    queryFn: () => api.sessions({ sort: "started_at", limit: 1 }),
    enabled: enabled && timezone !== undefined,
    staleTime: Infinity,
    // NOT `startedAt.slice(0, 10)`: startedAt is a UTC instant, so slicing it
    // yields a UTC calendar date, which is a third calendar on top of the two
    // we are reconciling. West of UTC that made "All" start the day AFTER the
    // oldest session and quietly omit it.
    select: (r) => {
      const oldest = r.sessions[0]?.startedAt
      return oldest === undefined || timezone === undefined
        ? undefined
        : todayIn(timezone, new Date(oldest))
    },
  })
}

/**
 * Resolves the URL range into dates, in the SERVER's calendar.
 *
 * Null until the timezone is known (and, for "All", the earliest session):
 * a window computed in the wrong calendar is not a smaller mistake than no
 * window, and every caller already has the `x ? body : null` idiom for parking
 * a query until its inputs exist.
 */
export function useDateWindow(range: RangeKey): DateWindow | null {
  const timezone = useServerTimezone()
  const earliest = useEarliestDate(range === "all")
  if (timezone === undefined) return null
  // `isSuccess`, not `data !== undefined`: a database with NO sessions resolves
  // successfully with no date, and must fall through to windowFor's default
  // rather than parking the dashboard forever on its empty state.
  if (range === "all" && !earliest.isSuccess) return null
  return windowFor(range, todayIn(timezone), earliest.data)
}
