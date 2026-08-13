// One fetch wrapper + hand-rolled type guards (no zod: the shapes are few and
// a guard you can read is worth more here than a schema DSL).
// Every non-2xx carries 03-api.md's envelope: { error: { code, message } }.
import type {
  AskResponse,
  CatalogResponse,
  DigestResponse,
  FeaturesResponse,
  IngestStatusResponse,
  ProjectsResponse,
  QueryRequest,
  QueryResponse,
  SessionDetailResponse,
  SessionsParams,
  SessionsResponse,
} from "./types"

const BASE = "/api"

export class ApiError extends Error {
  // Plain fields, not parameter properties: the app compiles with
  // erasableSyntaxOnly, which forbids the shorthand.
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status: number) {
    super(message)
    this.name = "ApiError"
    this.code = code
    this.status = status
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function isArrayOf(v: unknown, item: (x: unknown) => boolean): boolean {
  return Array.isArray(v) && v.every(item)
}

/** Throws rather than returning false: the message names the bad field. */
function expect(ok: boolean, what: string): void {
  if (!ok) throw new ApiError("MALFORMED_RESPONSE", `API response is missing ${what}.`, 200)
}

async function request<T>(path: string, guard: (body: unknown) => T, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: init?.body ? { "content-type": "application/json" } : undefined,
    })
  } catch {
    throw new ApiError("NETWORK", "Can't reach the API. Is it running on :3001?", 0)
  }

  const text = await res.text()
  let body: unknown
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    throw new ApiError("MALFORMED_RESPONSE", `API returned non-JSON (HTTP ${res.status}).`, res.status)
  }

  if (!res.ok) {
    const envelope = isObject(body) && isObject(body.error) ? body.error : undefined
    const code = typeof envelope?.code === "string" ? envelope.code : "INTERNAL"
    const message =
      typeof envelope?.message === "string" ? envelope.message : `Request failed (HTTP ${res.status}).`
    throw new ApiError(code, message, res.status)
  }
  return guard(body)
}

function post<T>(path: string, payload: unknown, guard: (b: unknown) => T): Promise<T> {
  return request(path, guard, { method: "POST", body: JSON.stringify(payload) })
}

function qs(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value))
  const out = search.toString()
  return out ? `?${out}` : ""
}

// --- guards -----------------------------------------------------------------

function asCatalog(body: unknown): CatalogResponse {
  expect(isObject(body) && isArrayOf(body.metrics, isObject) && isObject(body.roles), "a metric catalog")
  return body as CatalogResponse
}

function asQuery(body: unknown): QueryResponse {
  expect(isObject(body) && isArrayOf(body.rows, isObject) && isObject(body.annotations), "query rows")
  return body as QueryResponse
}

function asProjects(body: unknown): ProjectsResponse {
  expect(isObject(body) && isArrayOf(body.tree, isObject), "a project tree")
  return body as ProjectsResponse
}

function asSessions(body: unknown): SessionsResponse {
  expect(isObject(body) && isArrayOf(body.sessions, isObject), "a session list")
  return body as SessionsResponse
}

function asSessionDetail(body: unknown): SessionDetailResponse {
  expect(isObject(body) && isObject(body.session) && isArrayOf(body.turns, isObject), "session turns")
  return body as SessionDetailResponse
}

function asFeatures(body: unknown): FeaturesResponse {
  expect(isObject(body) && typeof body.llm === "boolean", "the llm feature flag")
  // Guarded, not assumed: every date window this app sends is computed in this
  // zone, so a server that stopped sending it must fail loudly here rather than
  // let the app silently fall back to the browser's calendar.
  expect(isObject(body) && typeof body.timezone === "string", "the analytics timezone")
  return body as FeaturesResponse
}

function asIngestStatus(body: unknown): IngestStatusResponse {
  expect(
    isObject(body) && (body.lastScanAt === null || typeof body.lastScanAt === "string"),
    "an ingest heartbeat"
  )
  return body as IngestStatusResponse
}

function asDigest(body: unknown): DigestResponse {
  expect(isObject(body) && (body.digest === null || isObject(body.digest)), "a digest or null")
  return body as DigestResponse
}

function asAsk(body: unknown): AskResponse {
  expect(isObject(body) && typeof body.answer === "string", "an answer")
  return body as AskResponse
}

// --- endpoints --------------------------------------------------------------

export const api = {
  catalog: () => request("/metadata/metrics", asCatalog),
  features: () => request("/metadata/features", asFeatures),
  ingestStatus: () => request("/metadata/ingest", asIngestStatus),
  projects: (mode: string, start: string, end: string) =>
    request(`/metadata/projects${qs({ mode, start, end })}`, asProjects),
  query: (body: QueryRequest) => post("/query", body, asQuery),
  sessions: (params: SessionsParams, cursor?: string | null) =>
    request(`/sessions${qs({ ...params, cursor })}`, asSessions),
  session: (id: string) => request(`/sessions/${encodeURIComponent(id)}`, asSessionDetail),
  digest: () => request("/digest/latest", asDigest),
  ask: (question: string) => post("/ask", { question }, asAsk),
}
