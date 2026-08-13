// Shell-level states. The one that matters most is the one a dashboard
// usually gets wrong: the data source being gone.
import { afterEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { App } from "./app"
import { renderWithProviders, stubProm } from "@/test/render"

afterEach(() => vi.unstubAllGlobals())

describe("App", () => {
  it("shows the full-page Prometheus alert instead of white-screening", async () => {
    stubProm({ promDown: true })
    renderWithProviders(<App />)

    // the phrase appears in both the title and the body copy, so the assertion
    // is on the state's slot rather than on a single matching node
    expect(await screen.findByText("pnpm obs:up")).toBeInTheDocument()
    expect(document.querySelectorAll('[data-slot="prom-unreachable"]')).toHaveLength(1)
    expect(screen.getAllByText(/Prometheus is not reachable at :9090/).length).toBeGreaterThan(0)
    // the header stays: the window picker and theme toggle still work
    expect(screen.getByRole("radiogroup", { name: "Time window" })).toBeInTheDocument()
  })

  it("renders the sections when Prometheus answers", async () => {
    stubProm({
      prom: [{ match: "http_requests_total", value: 3 }],
      budgets: { "api.query.warm.p95_ms": 50 },
    })
    renderWithProviders(<App />)

    await waitFor(() => expect(screen.getByText("Request latency")).toBeInTheDocument())
    expect(screen.getByText("Queues (BullMQ)")).toBeInTheDocument()
    expect(screen.getByText("Postgres pool")).toBeInTheDocument()
    expect(screen.getByText("Budgets")).toBeInTheDocument()
    expect(document.querySelector('[data-slot="prom-unreachable"]')).toBeNull()
  })

  it("pauses and resumes the auto-refresh", async () => {
    stubProm({ prom: [{ match: "up", value: 1 }] })
    renderWithProviders(<App />)

    const pause = await screen.findByRole("button", { name: "Pause auto-refresh" })
    expect(pause.dataset.paused).toBe("false")
    await userEvent.click(pause)

    const resume = await screen.findByRole("button", { name: "Resume auto-refresh" })
    expect(resume.dataset.paused).toBe("true")
    expect(resume).toHaveTextContent("Paused")
  })

  it("keeps every tile from reading 0 when a query returns no series", async () => {
    // no stubs at all: every expression comes back empty
    stubProm({ prom: [] })
    renderWithProviders(<App />)

    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="tile-value"]').length).toBeGreaterThan(0)
    )
    const values = [...document.querySelectorAll('[data-slot="tile-value"]')].map(
      (element) => element.textContent
    )
    expect(values.every((value) => value === "–")).toBe(true)
  })
})
