// TanStack Query v5 hooks. queryKey IS the request body (TanStack hashes with
// sorted keys, so the key is canonical JSON) — the same shape the server hashes
// for its own cache key. staleTime 30s per 04-web-app.md.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query"
import { api } from "./client"
import type {
  DateWindow,
  RangeKey,
} from "./range"
import { windowFor } from "./range"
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

export function useProjects(mode: RollupMode, window: DateWindow) {
  return useQuery({
    queryKey: ["projects", mode, window.start, window.end],
    queryFn: () => api.projects(mode, window.start, window.end),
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
 * When the newest session last had activity — the number the sidebar's
 * freshness line reports. It has to come from the server: timing the tab's own
 * uptime would call a six-hour-old ingest "synced 0s ago".
 */
export function useLatestActivity(pollMs: number) {
  return useQuery({
    queryKey: ["latest-activity"],
    queryFn: () => api.sessions({ sort: "-started_at", limit: 1 }),
    refetchInterval: pollMs,
    staleTime: 0,
    select: (r) => r.sessions[0]?.endedAt ?? r.sessions[0]?.startedAt ?? null,
  })
}

/** Oldest session's date, for the "All" range. One row, cached for the session. */
export function useEarliestDate(enabled: boolean) {
  return useQuery({
    queryKey: ["earliest-session"],
    queryFn: () => api.sessions({ sort: "started_at", limit: 1 }),
    enabled,
    staleTime: Infinity,
    select: (r) => r.sessions[0]?.startedAt?.slice(0, 10),
  })
}

/** Resolves the URL range into dates; "All" waits for the earliest session. */
export function useDateWindow(range: RangeKey, today: Date): DateWindow {
  const earliest = useEarliestDate(range === "all")
  return windowFor(range, today, earliest.data)
}
