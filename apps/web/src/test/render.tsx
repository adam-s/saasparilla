// Test harness: the providers every component expects, plus a fetch stub that
// answers by path so tests state API responses instead of wiring mocks.
import type { ReactElement, ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { vi } from "vitest"
import { TooltipProvider } from "@/components/ui/tooltip"

export interface RouteResponse {
  status?: number
  body: unknown
}

/** Path prefix → response. Longest match wins, so "/query" and "/metadata" can
 *  both be stubbed without ordering games. */
export function stubApi(routes: Record<string, RouteResponse>) {
  const fetchMock = vi.fn(async (input: string) => {
    const path = String(input).replace(/^\/api/, "").split("?")[0]
    const key = Object.keys(routes)
      .filter((candidate) => path.startsWith(candidate))
      .sort((a, b) => b.length - a.length)[0]
    const route = key ? routes[key] : undefined
    if (!route) return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: path } }), { status: 404 })
    return new Response(JSON.stringify(route.body), {
      status: route.status ?? 200,
      headers: { "content-type": "application/json" },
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
    <QueryClientProvider client={client}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>
  )
}

export function renderWithProviders(ui: ReactElement, { route = "/" }: { route?: string } = {}) {
  return render(
    <Providers>
      <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
    </Providers>
  )
}

/** The metric catalog shape the slot resolver needs, with fake ids so a test
 *  never depends on the real catalog. */
export const CATALOG = {
  metrics: [
    { id: "m.tokens", name: "Total tokens", unit: "tokens", description: "Tokens used.", groupBys: [] },
    { id: "m.cost", name: "Est. cost", unit: "usd", description: "Estimated spend.", groupBys: [] },
    { id: "m.sessions", name: "Sessions", unit: "count", description: "Conversations.", groupBys: [] },
    { id: "m.focus", name: "Focus time", unit: "seconds", description: "Active time.", groupBys: [] },
  ],
  roles: {
    "kpi.tokens": "m.tokens",
    "kpi.cost": "m.cost",
    "kpi.sessions": "m.sessions",
    "kpi.focus": "m.focus",
  },
}
