// The budgets board is what obs-verify and the snapshot suite screenshot, so
// its states are pinned here: pass, fail, the three flavours of "cannot
// measure", and the API being down while Prometheus is fine.
import { afterEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import { BudgetsBoard } from "./budgets-board"
import { renderWithProviders, stubProm } from "@/test/render"

afterEach(() => vi.unstubAllGlobals())

// The offline exemplar is a web.* budget: both query budgets became
// PromQL-measurable once query_duration_seconds started labelling the cache
// outcome, and only the browser-measured ones are still offline.
const BUDGETS = {
  "api.query.warm.p95_ms": 50,
  "web.dom_nodes.scale_50_to_5k": 1.25,
  "pg.pool.waiting.max": 0,
  "kafka.consumer_lag.max": 1000,
}

const rowFor = async (id: string): Promise<HTMLElement> => {
  const cell = await screen.findByText(id)
  return cell.closest("tr")!
}

describe("BudgetsBoard", () => {
  it("passes a budget whose measured value is inside it", async () => {
    stubProm({
      budgets: BUDGETS,
      prom: [{ match: 'route="/query"', value: 12 }],
    })
    renderWithProviders(<BudgetsBoard />)

    const row = await rowFor("api.query.warm.p95_ms")
    await waitFor(() => expect(row.dataset.verdict).toBe("pass"))
    expect(within(row).getByText("PASS")).toBeInTheDocument()
    expect(within(row).getByText("12 ms")).toBeInTheDocument()
  })

  it("fails a budget whose measured value is over it", async () => {
    stubProm({
      budgets: BUDGETS,
      prom: [
        { match: 'route="/query"', value: 120 },
        { match: "pg_pool_waiting", value: 3 },
      ],
    })
    renderWithProviders(<BudgetsBoard />)

    const row = await rowFor("pg.pool.waiting.max")
    await waitFor(() => expect(row.dataset.verdict).toBe("fail"))
    expect(within(row).getByText("FAIL")).toBeInTheDocument()
  })

  it("says which budgets only the offline scripts can measure", async () => {
    stubProm({ budgets: BUDGETS })
    renderWithProviders(<BudgetsBoard />)

    const row = await rowFor("web.dom_nodes.scale_50_to_5k")
    expect(row.dataset.verdict).toBe("offline")
    expect(within(row).getByText(/needs bench run/)).toBeInTheDocument()
    expect(within(row).getByText(/ui-spec/)).toBeInTheDocument()
  })

  it("names the milestone for a budget whose metric does not exist yet", async () => {
    stubProm({ budgets: BUDGETS })
    renderWithProviders(<BudgetsBoard />)

    const row = await rowFor("kafka.consumer_lag.max")
    expect(row.dataset.verdict).toBe("pending")
    expect(within(row).getByText(/arrives in M6/)).toBeInTheDocument()
  })

  it("substitutes EVERY {{range}}, not just the first — three-window queries must parse", async () => {
    // .replace with a string pattern substitutes one occurrence; the
    // error-rate expression carries three windows, and the half-substituted
    // query was a Prometheus parse error rendered as "no data in window".
    const fetchMock = stubProm({
      budgets: { "api.error_rate_5xx": 0 },
      prom: [{ match: "http_requests_total", value: 0 }],
    })
    renderWithProviders(<BudgetsBoard />)
    const row = await rowFor("api.error_rate_5xx")
    await waitFor(() => expect(row.dataset.verdict).toBe("pass"))

    const promQueries = fetchMock.mock.calls
      .map(([input]) => new URL(String(input), "http://obs.test").searchParams.get("query"))
      .filter((q): q is string => q !== null)
    expect(promQueries.length).toBeGreaterThan(0)
    for (const q of promQueries) expect(q).not.toContain("{{")
  })

  it("counts only the measurable budgets in 'N of M passing'", async () => {
    stubProm({
      budgets: BUDGETS,
      prom: [
        { match: 'route="/query"', value: 12 },
        { match: "pg_pool_waiting", value: 9 },
      ],
    })
    renderWithProviders(<BudgetsBoard />)

    // 4 budgets, 2 of them measurable here: one passes, one fails. The offline
    // and pending rows must not be counted either way.
    await waitFor(() => expect(screen.getByText(/1 of 2 passing/)).toBeInTheDocument())
    expect(screen.queryByText(/unmeasured/)).not.toBeInTheDocument()
  })

  it("says how many budgets went UNMEASURED rather than shrinking the denominator", async () => {
    // A promql budget whose query returns nothing is a gap in coverage, not a
    // pass. Filtering it out of "N of M" let a quiet window read "1 of 1
    // passing" while another budget was being checked by nobody.
    stubProm({
      budgets: { "api.query.warm.p95_ms": 50, "pg.pool.waiting.max": 0 },
      prom: [{ match: "pg_pool_waiting", value: 0 }], // warm p95 answers nothing
    })
    renderWithProviders(<BudgetsBoard />)

    const row = await rowFor("api.query.warm.p95_ms")
    await waitFor(() => expect(row.dataset.verdict).toBe("nodata"))
    expect(screen.getByText(/1 of 1 passing · 1 unmeasured/)).toBeInTheDocument()
  })

  it("shows its own error when the API is down, and says the rest still works", async () => {
    stubProm({ budgets: null })
    renderWithProviders(<BudgetsBoard />)

    const alert = await screen.findByText(/Budgets unavailable/)
    expect(alert).toBeInTheDocument()
    expect(screen.getByText(/only need Prometheus/)).toBeInTheDocument()
  })

  it("renders no budget rows when a measured value is missing, not a zero", async () => {
    stubProm({ budgets: { "api.events.p99_ms": 100 } })
    renderWithProviders(<BudgetsBoard />)

    const row = await rowFor("api.events.p99_ms")
    await waitFor(() => expect(row.dataset.verdict).toBe("nodata"))
    expect(within(row).getByText(/no data in window/)).toBeInTheDocument()
  })
})
