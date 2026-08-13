// The sessions page's contract with the URL: every filter and the sort are
// query params, so a view can be linked and reloaded.
import { describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes, useLocation } from "react-router"
import { SessionsPage } from "./sessions"
import { CATALOG, Providers, stubApi } from "@/test/render"

const SESSION = {
  id: "s-1",
  title: "Span interview prep plan",
  project: { id: "-Users-demo", name: "demo" },
  startedAt: "2026-08-12T16:44:39Z",
  endedAt: "2026-08-12T19:02:11Z",
  durationSec: 8252,
  turnCount: 9,
  model: "claude-fable-5",
  gitBranch: "main",
  tokens: { input: 91_000, output: 48_000, cacheRead: 1_730_000, cacheCreation: 210_000 },
  estCostUsd: 12.41,
  shape: "delegation",
  active: false,
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="url">{`${location.pathname}${location.search}`}</output>
}

function renderPage() {
  stubApi({
    "/metadata/metrics": { body: CATALOG },
    // timezone is load-bearing, not decoration: the page parks until it
    // knows which calendar its date window belongs to.
    "/metadata/features": { body: { llm: false, llmProvider: "none", timezone: "UTC" } },
    "/sessions": { body: { sessions: [SESSION], nextCursor: null } },
    "/query": {
      body: {
        rows: [{ "m.sessions": 412 }],
        annotations: { timezone: "UTC", watermarkVersion: 1 },
        nextCursor: null,
      },
    },
  })
  return render(
    <Providers>
      <MemoryRouter initialEntries={["/sessions"]}>
        <LocationProbe />
        <Routes>
          <Route path="/sessions" element={<SessionsPage />} />
        </Routes>
      </MemoryRouter>
    </Providers>
  )
}

describe("SessionsPage", () => {
  it("renders the rows and the total count caption", async () => {
    renderPage()
    expect(await screen.findByText("Span interview prep plan")).toBeInTheDocument()
    expect(await screen.findByText("412 sessions")).toBeInTheDocument()
  })

  it("mirrors a sort click into the URL", async () => {
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByLabelText("Sort by Tokens"))
    await waitFor(() => expect(screen.getByTestId("url").textContent).toContain("sort=-tokens"))
    // A second click flips to ascending rather than re-sending the same sort.
    await user.click(screen.getByLabelText("Sort by Tokens"))
    await waitFor(() => expect(screen.getByTestId("url").textContent).toMatch(/sort=tokens(&|$)/))
  })

  it("mirrors a shape filter into the URL and asks the API for it", async () => {
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByLabelText("Filter by shape"))
    await user.click(await screen.findByRole("option", { name: "thrash" }))

    await waitFor(() => expect(screen.getByTestId("url").textContent).toContain("shape=thrash"))
    await waitFor(() => {
      const calls = vi.mocked(globalThis.fetch).mock.calls.map(([url]) => String(url))
      expect(calls.some((url) => url.startsWith("/api/sessions") && url.includes("shape=thrash"))).toBe(
        true
      )
    })
  })

  it("offers a way back once filters are on", async () => {
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByLabelText("Filter by shape"))
    await user.click(await screen.findByRole("option", { name: "thrash" }))
    await user.click(await screen.findByRole("button", { name: "Clear filters" }))
    await waitFor(() => expect(screen.getByTestId("url").textContent).not.toContain("shape="))
  })
})
