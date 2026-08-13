import { afterEach, describe, expect, it, vi } from "vitest"
import { instant, latestValue, PromError, range } from "./client"

const envelope = (result: unknown) =>
  new Response(JSON.stringify({ status: "success", data: { result } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })

afterEach(() => vi.unstubAllGlobals())

describe("instant()", () => {
  it("reads the single point of a vector result", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => envelope([{ metric: { job: "api" }, value: [1000, "2.5"] }]))
    )
    expect(await instant("up")).toEqual([{ labels: { job: "api" }, points: [[1000, 2.5]] }])
  })

  it("flags a network failure as unreachable — that is the full-page state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("connection refused")
      })
    )
    await expect(instant("up")).rejects.toMatchObject({ unreachable: true })
  })

  it("treats a 502 from the proxy as unreachable too", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 502 })))
    const error = await instant("up").catch((e: PromError) => e)
    expect((error as PromError).unreachable).toBe(true)
  })

  it("surfaces a PromQL rejection as a query error, NOT as unreachable", async () => {
    // a bad expression must not tell the reader the obs stack is down
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ status: "error", error: "parse error" }), { status: 400 })
      )
    )
    const error = await instant("sum(").catch((e: PromError) => e)
    expect((error as PromError).unreachable).toBe(false)
    expect((error as Error).message).toBe("parse error")
  })
})

describe("range()", () => {
  it("passes start, end and step, and parses every point", async () => {
    // typed parameter so mock.calls carries the URL — an argless mock types
    // its calls as an empty tuple and the assertion below will not compile
    // the stub echoes its own URL back as a label, which both types
    // mock.calls (an argless mock types them as an empty tuple) and lets the
    // assertion below read the request the client actually built
    const fetchMock = vi.fn(async (input: string) =>
      envelope([
        {
          metric: { requested: input },
          values: [
            [1, "1"],
            [2, "3"],
          ],
        },
      ])
    )
    vi.stubGlobal("fetch", fetchMock)
    const result = await range("up", { start: 10, end: 70, step: 5 })
    expect(result[0]!.points).toEqual([
      [1, 1],
      [2, 3],
    ])
    const url = result[0]!.labels.requested!
    expect(url).toContain("start=10")
    expect(url).toContain("end=70")
    expect(url).toContain("step=5")
  })
})

describe("latestValue()", () => {
  it("is null for no series — the tile must render '–', not 0", () => {
    expect(latestValue([])).toBeNull()
  })

  it("is null when the only value is NaN (0/0 in a ratio query)", () => {
    expect(latestValue([{ labels: {}, points: [[1, Number.NaN]] }])).toBeNull()
  })

  it("sums the last point across series", () => {
    expect(
      latestValue([
        { labels: {}, points: [[1, 2]] },
        {
          labels: {},
          points: [
            [1, 1],
            [2, 5],
          ],
        },
      ])
    ).toBe(7)
  })
})
