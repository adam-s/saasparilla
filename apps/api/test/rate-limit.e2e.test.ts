// Every route the app publishes is rate-limited, except the ones 03-api.md
// names as exempt.
//
// Written this way because the guard is OPT-IN: a new controller is unlimited
// until somebody remembers the decorator, and `/mcp` shipped exactly that way —
// the endpoint table said "yes", the controller had no guard, and the one write
// verb that spends plan-billed model calls had no per-IP bound at all. Nothing
// noticed, because nothing compared the published route set against the guarded
// one.
//
// So the route list is ENUMERATED from the app's own OpenAPI document rather
// than hand-written here. A hand list is what broke M3, M4 and M5: it agrees
// with itself and misses the member nobody thought of.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import type { Pool } from "pg";
import { RateLimitStore } from "../src/common/rate-limit.guard.ts";
import { bootTestApp } from "./support.ts";

let app: INestApplication;
let pool: Pool;
let store: RateLimitStore;

/** 03-api.md's endpoint table, "rate-limited: no" column. Intake and liveness:
 *  a limiter on /hooks would drop telemetry Claude Code cannot resend, and one
 *  on /healthz would make a probe look like an outage. */
const EXEMPT = ["/healthz", "/hooks", "/perf/budgets", "/otel"];

/** Not in the OpenAPI document — it speaks JSON-RPC and is deliberately
 *  excluded (see mcp.controller.ts) — so it is named here, with the reason. */
const EXTRA = [{ method: "post" as const, path: "/mcp" }];

beforeAll(async () => {
  ({ app, pool } = await bootTestApp({
    database: "saasparilla_ratelimit_e2e",
    redisDb: 1, // next free DOWN from 15; registry in support.ts
    env: { DIGEST_ENABLED: "false", LLM_PROVIDER: "none", TZ: "UTC" },
  }));
  store = app.get(RateLimitStore);
}, 120_000);

afterAll(async () => {
  await app.close();
  await pool.end();
});

/** Fire until a 429 appears, or give up. Bodies are deliberately junk: the
 *  guard runs BEFORE the handler, so a 400 and a 429 are both proof the request
 *  reached the limiter — only the 429 proves the limiter is attached. */
async function hammer(method: "get" | "post", path: string, attempts = 30): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < attempts; i++) {
    const agent = request(app.getHttpServer());
    const response = method === "post" ? await agent.post(path).send({}) : await agent.get(path);
    statuses.push(response.status);
    if (response.status === 429) break;
  }
  return statuses;
}

/** Concrete stand-ins for path params — the value never matters, because the
 *  limiter answers before the handler looks at it. */
const concrete = (path: string): string =>
  path.replace(/\{[^}]+\}/g, "00000000-0000-4000-8000-000000000001");

describe("the rate limiter covers every published route", () => {
  it("429s on each documented route, and on /mcp", async () => {
    const spec = await request(app.getHttpServer()).get("/api-docs-json").expect(200);
    const routes: { method: "get" | "post"; path: string }[] = [];
    for (const [path, methods] of Object.entries(spec.body.paths as Record<string, object>))
      for (const method of Object.keys(methods))
        if (method === "get" || method === "post")
          routes.push({ method, path: concrete(path) });

    // Positive precondition: the document must actually describe a system. An
    // empty spec would make every assertion below vacuously true.
    expect(routes.length).toBeGreaterThan(5);

    const guarded = [...routes, ...EXTRA].filter(
      (route) => !EXEMPT.some((prefix) => route.path.startsWith(prefix)),
    );
    expect(guarded.some((route) => route.path === "/mcp")).toBe(true);

    const unlimited: string[] = [];
    for (const route of guarded) {
      store.limit = 3; // /ask keeps its own 10/min window, hence 30 attempts
      const statuses = await hammer(route.method, route.path);
      if (!statuses.includes(429)) unlimited.push(`${route.method.toUpperCase()} ${route.path}`);
    }
    expect(unlimited).toEqual([]);
  }, 120_000);

  it("leaves the exempt routes alone, so the list above is a decision not a gap", async () => {
    // The other direction: if everything 429'd, the check above would pass
    // while saying nothing about whether the guard is applied deliberately.
    store.limit = 3;
    const statuses = await hammer("get", "/healthz", 12);
    expect(statuses).not.toContain(429);
  }, 60_000);
});
