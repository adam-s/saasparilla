// Test harness: the providers every component expects, plus a fetch stub that
// answers PromQL by pattern so a test states "this expression returns these
// samples" instead of wiring mocks per hook.
import type { ReactElement, ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render } from "@testing-library/react"
import { vi } from "vitest"
import { ThemeProvider } from "@/components/theme-provider"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ObsWindowProvider } from "@/state"

export interface PromStub {
  /** Substring of the PromQL expression this stub answers. */
  match: string
  /** Instant value, or a series of [unixSeconds, value] points. */
  value?: number
  points?: [number, number][]
  labels?: Record<string, string>
}

export interface StubOptions {
  prom?: PromStub[]
  /** Every Prometheus call rejects at the network level. */
  promDown?: boolean
  labels?: Record<string, string[]>
  budgets?: Record<string, number> | null
  /** The API answers, but with an error status. */
  budgetsStatus?: number
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

export function stubProm(options: StubOptions = {}) {
  const fetchMock = vi.fn(async (input: string) => {
    const url = new URL(String(input), "http://obs.test")
    const path = url.pathname

    if (path.startsWith("/api/perf/budgets")) {
      if (options.budgets === null) throw new TypeError("connection refused")
      if (options.budgetsStatus !== undefined)
        return json({ error: { code: "INTERNAL" } }, options.budgetsStatus)
      return json({ ...(options.budgets ?? {}), loadedAt: "2026-08-12T00:00:00.000Z" })
    }

    if (options.promDown === true) throw new TypeError("connection refused")

    if (path.includes("/label/")) {
      const label = path.split("/label/")[1]!.split("/")[0]!
      return json({ status: "success", data: options.labels?.[label] ?? [] })
    }

    const query = url.searchParams.get("query") ?? ""
    const isRange = path.endsWith("query_range")
    const stubs = (options.prom ?? []).filter((stub) => query.includes(stub.match))
    return json({
      status: "success",
      data: {
        resultType: isRange ? "matrix" : "vector",
        result: stubs.map((stub) => ({
          metric: stub.labels ?? {},
          ...(isRange
            ? { values: (stub.points ?? [[1, stub.value ?? 0]]).map(([t, v]) => [t, String(v)]) }
            : { value: [1, String(stub.points?.at(-1)?.[1] ?? stub.value ?? 0)] }),
        })),
      },
    })
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

export function Providers({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0, gcTime: 0 } },
  })
  return (
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ObsWindowProvider>{children}</ObsWindowProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  )
}

export const renderWithProviders = (ui: ReactElement) =>
  render(<Providers>{ui}</Providers>)
