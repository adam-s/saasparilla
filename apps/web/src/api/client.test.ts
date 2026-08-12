import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError, api } from "./client"

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(
    async (...args: unknown[]): Promise<Response> => {
      void args
      return new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      })
    }
  )
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

afterEach(() => vi.unstubAllGlobals())

describe("api client", () => {
  it("returns the parsed body on success", async () => {
    mockFetch(200, { metrics: [{ id: "x" }], roles: {} })
    await expect(api.catalog()).resolves.toEqual({ metrics: [{ id: "x" }], roles: {} })
  })

  it("surfaces the server's error code and message verbatim", async () => {
    mockFetch(400, { error: { code: "INVALID_METRIC", message: "Unknown metric id 'x'." } })
    await expect(api.catalog()).rejects.toMatchObject({
      code: "INVALID_METRIC",
      message: "Unknown metric id 'x'.",
      status: 400,
    })
  })

  it("keeps a 429 recognizable so the UI can say 'rate limited'", async () => {
    mockFetch(429, { error: { code: "RATE_LIMITED", message: "Too many requests." } })
    await expect(api.ask("hi")).rejects.toMatchObject({ code: "RATE_LIMITED", status: 429 })
  })

  it("reports an unreachable API instead of throwing TypeError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch")
      })
    )
    const error = await api.features().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).code).toBe("NETWORK")
  })

  it("rejects a well-formed HTTP response with the wrong body shape", async () => {
    mockFetch(200, { sessions: "not-an-array" })
    await expect(api.sessions({})).rejects.toMatchObject({ code: "MALFORMED_RESPONSE" })
  })

  it("rejects non-JSON bodies (a proxy error page, typically)", async () => {
    mockFetch(200, "<html>oops</html>")
    await expect(api.features()).rejects.toMatchObject({ code: "MALFORMED_RESPONSE" })
  })

  it("builds query strings without empty params and encodes the id", async () => {
    const fetchMock = mockFetch(200, { session: {}, turns: [] })
    await api.session("a/b c")
    expect(fetchMock.mock.calls[0][0]).toBe("/api/sessions/a%2Fb%20c")

    const listMock = mockFetch(200, { sessions: [], nextCursor: null })
    await api.sessions({ q: "", shape: "thrash", limit: 50 }, null)
    expect(listMock.mock.calls[0][0]).toBe("/api/sessions?shape=thrash&limit=50")
  })
})
