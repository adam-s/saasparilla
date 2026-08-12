// Pass 2 caught this line wrong TWICE with no test on it: first it timed the
// tab's uptime (a dead ingest read "Synced 0s ago"), then the newest session's
// age (an idle afternoon read "Ingest stale"). These pin the heartbeat
// semantics: only the scanner's own timestamp decides.
import { describe, expect, it, vi } from "vitest"
import { screen } from "@testing-library/react"
import { IngestStatus } from "./ingest-status"
import { renderWithProviders, stubApi } from "@/test/render"

function withHeartbeat(msAgo: number | null) {
  stubApi({
    "/metadata/ingest": {
      body: {
        lastScanAt: msAgo === null ? null : new Date(Date.now() - msAgo).toISOString(),
        lastDataAt: null,
        watermarkVersion: 1,
      },
    },
  })
}

describe("IngestStatus", () => {
  it("reads synced when the scanner confirmed recently — even with no new data", async () => {
    withHeartbeat(20_000)
    renderWithProviders(<IngestStatus />)
    expect(await screen.findByText(/Synced 20s ago/)).toBeInTheDocument()
  })

  it("reads stale only when the heartbeat itself is old", async () => {
    withHeartbeat(6 * 60_000)
    renderWithProviders(<IngestStatus />)
    const line = await screen.findByText("Ingest stale (>5 min)")
    expect(line.closest("p")?.className).toMatch(/text-destructive/)
  })

  it("says so when ingest has never run", async () => {
    withHeartbeat(null)
    renderWithProviders(<IngestStatus />)
    expect(await screen.findByText("Ingest has never run")).toBeInTheDocument()
  })

  it("distinguishes an unreachable API from a stale ingest", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch")
      })
    )
    renderWithProviders(<IngestStatus />)
    expect(await screen.findByText("API unreachable")).toBeInTheDocument()
  })
})
