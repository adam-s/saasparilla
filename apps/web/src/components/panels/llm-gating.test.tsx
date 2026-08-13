// The feature flag, asserted at the place it is spent.
//
// 06-verification.md §LLM: "with LLM_PROVIDER=none … both panels absent,
// everything else identical". The gating exists (dashboard.tsx renders the
// panels behind `llm`), but until now nothing asserted it — and the panels'
// own tests cannot, because they render the panels directly. A flag that is
// wrong in this direction shows a user two panels whose endpoints answer 503.
import { describe, expect, it } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import { Dashboard } from "./dashboard"
import { renderWithProviders, stubApi } from "@/test/render"

const CATALOG = {
  metrics: [
    { id: "sessions.count", name: "Sessions", unit: "count", description: "", groupBys: [] },
    { id: "tokens.total", name: "Tokens", unit: "tokens", description: "", groupBys: [] },
    { id: "cost.estimated", name: "Cost", unit: "usd", description: "", groupBys: [] },
    { id: "focus.time", name: "Focus", unit: "seconds", description: "", groupBys: [] },
    { id: "tools.calls", name: "Tools", unit: "count", description: "", groupBys: ["tool"] },
  ],
  roles: {
    "kpi.tokens": "tokens.total",
    "kpi.cost": "cost.estimated",
    "kpi.sessions": "sessions.count",
    "kpi.focus": "focus.time",
    "panel.tools": "tools.calls",
    "series.tokensTotal": "tokens.total",
    "series.tokensOutput": "tokens.total",
    "series.tokensCacheRead": "tokens.total",
    "panel.shapes": "sessions.count",
  },
}

function mount(llm: boolean) {
  stubApi({
    "/metadata/metrics": { body: CATALOG },
    // timezone is required: the dashboard parks until it knows the calendar.
    "/metadata/features": { body: { llm, llmProvider: llm ? "claude-cli" : "none", timezone: "UTC" } },
    "/metadata/ingest": { body: { lastScanAt: null, lastDataAt: null, watermarkVersion: 1 } },
    "/query": { body: { rows: [], annotations: { timezone: "UTC", watermarkVersion: 1 }, nextCursor: null } },
    "/sessions": { body: { sessions: [], nextCursor: null } },
    "/digest/latest": { body: { digest: null } },
  })
  return renderWithProviders(<Dashboard />)
}

describe("the LLM panels are gated on the feature flag", () => {
  it("renders neither panel when the server reports llm: false", async () => {
    mount(false)
    // Wait for the dashboard to settle past its skeleton, so "absent" is a
    // decision the component made rather than a frame it had not reached.
    await waitFor(() => expect(screen.getByText(/Focus time/i)).toBeTruthy())
    expect(document.querySelector('[data-slot="digest"]')).toBeNull()
    expect(document.querySelector('[data-slot="ask"]')).toBeNull()
  })

  it("renders both when it reports llm: true — so the check above is not vacuous", async () => {
    mount(true)
    await waitFor(() => expect(document.querySelector('[data-slot="digest"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="ask"]')).not.toBeNull()
  })
})
