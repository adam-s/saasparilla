import { describe, expect, it } from "vitest"
import { screen } from "@testing-library/react"
import { SessionTimeline } from "./session-timeline"
import type { Turn } from "@/api/types"
import { renderWithProviders } from "@/test/render"

function turn(idx: number, calls: Turn["toolCalls"]): Turn {
  return {
    idx,
    startedAt: "2026-08-12T14:30:00Z",
    endedAt: "2026-08-12T14:31:00Z",
    promptChars: 2411,
    tokens: { input: 12_100, output: 3_400 },
    toolCalls: calls,
  }
}

const OK = {
  id: "toolu_ok",
  name: "Bash",
  category: "execute",
  startedAt: "2026-08-12T14:30:01Z",
  durationMs: 1240,
  isError: false,
}
const FAILED = { ...OK, id: "toolu_err", name: "Edit", category: "write", isError: true }

describe("SessionTimeline", () => {
  it("labels a chip with name and duration", () => {
    renderWithProviders(<SessionTimeline turns={[turn(0, [OK])]} />)
    expect(screen.getByText("Bash · 1.2s")).toBeInTheDocument()
  })

  it("rings an errored call and marks it with more than color", () => {
    renderWithProviders(<SessionTimeline turns={[turn(0, [FAILED])]} />)
    const chip = screen.getByRole("img", { name: /Edit.*errored/ })
    expect(chip.className).toMatch(/ring-destructive/)
    expect(chip).toHaveTextContent("⚠")
  })

  it("describes each chip fully without making it a dead control", () => {
    renderWithProviders(<SessionTimeline turns={[turn(0, [OK])]} />)
    expect(screen.getByRole("img", { name: "Bash, 1.2s, execute" })).toBeInTheDocument()
    // A chip has no action, so it must not be announced as a button.
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
  })

  it("says so when a turn used no tools", () => {
    renderWithProviders(<SessionTimeline turns={[turn(0, [])]} />)
    expect(screen.getByText("(no tools)")).toBeInTheDocument()
  })

  it("shows per-turn tokens and the prompt size", () => {
    renderWithProviders(<SessionTimeline turns={[turn(4, [OK])]} />)
    expect(screen.getByText("#5")).toBeInTheDocument()
    expect(screen.getByText("2.4K chars")).toBeInTheDocument()
    expect(screen.getByText(/in 12.1K \/ out 3.4K/)).toBeInTheDocument()
  })

  // How many rows the window actually holds is a layout question, and jsdom has
  // no layout — ui-spec.mjs asserts the row count in a real browser. What is
  // testable here is the switch: past the threshold the list becomes a scroll
  // container and stops rendering every turn.
  it("switches long sessions into a windowed scroll container", () => {
    const many = Array.from({ length: 400 }, (_, i) => turn(i, [OK]))
    const { container } = renderWithProviders(<SessionTimeline turns={many} />)
    const list = container.querySelector('[data-slot="timeline"]')!
    expect(list.className).toContain("overflow-y-auto")
    expect(container.querySelectorAll("[data-index]").length).toBeLessThan(many.length)
  })

  it("renders a short session in full, with no scroll container", () => {
    const few = Array.from({ length: 3 }, (_, i) => turn(i, [OK]))
    const { container } = renderWithProviders(<SessionTimeline turns={few} />)
    const list = container.querySelector('[data-slot="timeline"]')!
    expect(list.className).not.toContain("overflow-y-auto")
    expect(screen.getAllByText("Bash · 1.2s")).toHaveLength(3)
  })
})
