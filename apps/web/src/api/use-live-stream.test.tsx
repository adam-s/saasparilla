// The live plane's contract, from the client side. jsdom has no EventSource,
// so it gets a fake one the test can drive — which is the right seam anyway:
// what matters is what the hook DOES with frames, not that the browser can
// open a socket.
//
// The load-bearing assertion is the last one. NOT_LIVE is a deny-list, so a
// query added tomorrow is live by default — and the only way that stays true
// is if something checks the exclusions still name real hooks. A stale
// exclusion (a renamed key) would silently freeze that panel forever.
import { act, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NOT_LIVE, useLiveStream } from "./use-live-stream"

class FakeEventSource {
  static last: FakeEventSource | null = null
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  // Plain field + assignment, not a parameter property: this app compiles
  // with erasableSyntaxOnly, which forbids the shorthand (see api/client.ts).
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.last = this
  }
  close(): void {
    this.closed = true
  }
  emit(watermarkVersion: number): void {
    this.onmessage?.({ data: JSON.stringify({ watermarkVersion }) })
  }
}

let client: QueryClient
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
)

/** Seeds one cached entry per key so invalidation has something to act on.
 *  Keys are `unknown[]`, not `string[]` — real keys carry request objects
 *  (`["query", body]`), which is exactly the shape the predicate must handle. */
function seed(keys: readonly unknown[][]): void {
  for (const key of keys) client.setQueryData(key, { seeded: true })
}

const isStale = (key: readonly unknown[]): boolean =>
  client.getQueryCache().find({ queryKey: key })?.isStale() ?? false

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  FakeEventSource.last = null
  vi.stubGlobal("EventSource", FakeEventSource)
})

afterEach(() => {
  vi.unstubAllGlobals()
  client.clear()
})

describe("useLiveStream", () => {
  it("connects to the SSE endpoint through the api proxy prefix", () => {
    renderHook(() => useLiveStream(), { wrapper })
    expect(FakeEventSource.last?.url).toBe("/api/stream")
  })

  it("records the greeting version WITHOUT invalidating", async () => {
    // The first frame reports the version the page already rendered against.
    // Acting on it would make every mount refetch the whole dashboard.
    seed([["query", { a: 1 }]])
    const { result } = renderHook(() => useLiveStream(), { wrapper })
    act(() => FakeEventSource.last!.emit(7))

    await waitFor(() => expect(result.current.version).toBe(7))
    expect(isStale(["query", { a: 1 }])).toBe(false)
  })

  it("invalidates live queries when the version steps", async () => {
    seed([["query", { a: 1 }], ["sessions", { page: 1 }], ["digest"]])
    renderHook(() => useLiveStream(), { wrapper })

    act(() => FakeEventSource.last!.emit(7))
    act(() => FakeEventSource.last!.emit(8))

    await waitFor(() => {
      expect(isStale(["query", { a: 1 }])).toBe(true)
      expect(isStale(["sessions", { page: 1 }])).toBe(true)
      expect(isStale(["digest"])).toBe(true)
    })
  })

  it("leaves the excluded keys alone across a step", async () => {
    seed([["catalog"], ["features"], ["ingest-status"], ["earliest-session", "UTC"], ["query", {}]])
    renderHook(() => useLiveStream(), { wrapper })

    act(() => FakeEventSource.last!.emit(7))
    act(() => FakeEventSource.last!.emit(8))

    await waitFor(() => expect(isStale(["query", {}])).toBe(true))
    expect(isStale(["catalog"])).toBe(false)
    expect(isStale(["features"])).toBe(false)
    expect(isStale(["ingest-status"])).toBe(false)
    expect(isStale(["earliest-session", "UTC"])).toBe(false)
  })

  it("does not invalidate when the same version repeats", async () => {
    seed([["query", {}]])
    renderHook(() => useLiveStream(), { wrapper })

    act(() => FakeEventSource.last!.emit(7))
    act(() => FakeEventSource.last!.emit(7))
    act(() => FakeEventSource.last!.emit(7))

    await waitFor(() => expect(FakeEventSource.last!.onmessage).toBeTruthy())
    expect(isStale(["query", {}])).toBe(false)
  })

  it("survives an unparseable frame instead of tearing down", async () => {
    seed([["query", {}]])
    const { result } = renderHook(() => useLiveStream(), { wrapper })

    act(() => FakeEventSource.last!.onmessage?.({ data: "not json" }))
    act(() => FakeEventSource.last!.emit(7))
    act(() => FakeEventSource.last!.emit(8))

    await waitFor(() => expect(isStale(["query", {}])).toBe(true))
    expect(result.current.state).toBe("live")
  })

  it("reports the gap so stale numbers cannot pass as live", async () => {
    const { result } = renderHook(() => useLiveStream(), { wrapper })
    act(() => FakeEventSource.last!.onopen?.())
    await waitFor(() => expect(result.current.state).toBe("live"))

    act(() => FakeEventSource.last!.onerror?.())
    await waitFor(() => expect(result.current.state).toBe("down"))
  })

  it("closes the stream on unmount", () => {
    const { unmount } = renderHook(() => useLiveStream(), { wrapper })
    const source = FakeEventSource.last!
    unmount()
    expect(source.closed).toBe(true)
  })

  it("every excluded key names a query the app actually uses", async () => {
    // Enumerated from hooks.ts, the module that SERVES the keys, by reading
    // its exported hooks rather than regex-scanning the file. A renamed key
    // leaves a dead exclusion behind, and a dead exclusion is a panel that
    // silently stopped being live.
    const hooks = await import("./hooks")
    const source = Object.values(hooks)
      .map((value) => (typeof value === "function" ? String(value) : ""))
      .join("\n")

    for (const excluded of NOT_LIVE) {
      expect(source, `NOT_LIVE has "${excluded}" but no hook uses it`).toContain(`"${excluded}"`)
    }
  })
})
