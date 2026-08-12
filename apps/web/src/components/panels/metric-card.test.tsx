import { describe, expect, it } from "vitest"
import { screen } from "@testing-library/react"
import { MetricCard } from "./metric-card"
import { renderWithProviders } from "@/test/render"

const TOKENS = {
  id: "m.tokens",
  name: "Total tokens",
  unit: "tokens" as const,
  description: "Input + output tokens across all requests.",
  groupBys: [],
}
const COST = { ...TOKENS, id: "m.cost", name: "Est. cost", unit: "usd" as const }

describe("MetricCard", () => {
  it("renders the value in its unit's format with the delta", () => {
    renderWithProviders(<MetricCard entry={TOKENS} value={1_200_000} previous={1_000_000} isLoading={false} />)
    expect(screen.getByText("1.2M")).toBeInTheDocument()
    expect(screen.getByText("▲ 20.0%")).toBeInTheDocument()
  })

  it("renders an en dash, not a zero, when the metric has no value", () => {
    renderWithProviders(<MetricCard entry={COST} value={null} previous={null} isLoading={false} />)
    expect(screen.getAllByText("–").length).toBeGreaterThan(0)
    expect(screen.queryByText("~$0.00")).not.toBeInTheDocument()
  })

  it("has no delta when the previous period is empty", () => {
    renderWithProviders(<MetricCard entry={TOKENS} value={500} previous={null} isLoading={false} />)
    expect(screen.getByText("500")).toBeInTheDocument()
    expect(screen.getByText("–")).toBeInTheDocument()
  })

  it("marks a cost increase as bad and a token increase as neutral", () => {
    const { unmount } = renderWithProviders(
      <MetricCard entry={COST} value={10} previous={5} isLoading={false} />
    )
    expect(screen.getByText("▲ 100.0%").className).toMatch(/bg-destructive/)
    unmount()

    renderWithProviders(<MetricCard entry={TOKENS} value={10} previous={5} isLoading={false} />)
    expect(screen.getByText("▲ 100.0%").className).not.toMatch(/bg-destructive/)
  })

  it("shows a skeleton, not a zero, while the catalog is loading", () => {
    const { container } = renderWithProviders(
      <MetricCard entry={undefined} value={null} previous={null} isLoading />
    )
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0)
    expect(screen.queryByText("0")).not.toBeInTheDocument()
  })
})
