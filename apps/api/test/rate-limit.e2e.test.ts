// Every route the app SERVES is rate-limited, except the ones 03-api.md's
// endpoint index marks "rate-limited: no".
//
// Written this way because the guard is OPT-IN: a new controller is unlimited
// until somebody remembers the decorator, and `/mcp` shipped exactly that way —
// the endpoint table said "yes", the controller had no guard, and the one write
// verb that spends plan-billed model calls had no per-IP bound at all. Nothing
// noticed, because nothing compared the served route set against the guarded
// one.
//
// BOTH lists are enumerated from a source of truth, and neither is this file:
//
//   what is served  ← Express's own router, the thing that actually dispatches
//   what is exempt  ← the `rate-limited` column of 03-api.md's endpoint index
//
// The first version of this test read the route set from the OpenAPI document.
// That was wrong in the most embarrassing available way: the document has an
// opt-out decorator, `@ApiExcludeController`, and that decorator is exactly what
// hid `/mcp`. Enumerating from it means the next excluded controller is invisible
// again — measured, not theorised: the document lists 13 paths where the router
// serves 15, and the two it omits are `/metrics` and `/mcp`.
// A route source that cannot see the bug class this file exists to catch is not
// a source of truth, however automatic it looks.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import type { Pool } from "pg";
import { RateLimitStore } from "../src/common/rate-limit.guard.ts";
import { bootTestApp } from "./support.ts";

let app: INestApplication;
let pool: Pool;
let store: RateLimitStore;

interface Route {
  method: "get" | "post";
  path: string;
}

/** Swagger registers its own UI and spec routes on the same router. They are not
 *  in the endpoint index because they are not part of the API — 03-api.md
 *  §OpenAPI describes them as where the spec is *served*. One named exception,
 *  stated with its reason, rather than a deny-list of paths that happen to be
 *  unguarded today. */
const SWAGGER = "/api-docs";

/** What the app actually dispatches. Express 5 exposes the router as `.router`
 *  (`._router` in 4); each layer that carries a `.route` is a real endpoint. */
function servedRoutes(instance: {
  router?: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] };
}): Route[] {
  const routes: Route[] = [];
  for (const layer of instance.router?.stack ?? []) {
    const route = layer.route;
    if (route === undefined || route.path.startsWith(SWAGGER)) continue;
    // `/mcp` is @All, so its methods object lists every verb express knows.
    // POST is the one JSON-RPC uses, and the guard runs before the method
    // matters at all.
    const method = route.methods["post"] === true ? "post" : "get";
    if (route.methods["post"] !== true && route.methods["get"] !== true) continue;
    routes.push({ method, path: route.path });
  }
  return routes;
}

/** The `rate-limited` column of 03-api.md's endpoint index. Parsed rather than
 *  transcribed: a transcribed policy drifts from the policy, silently, and this
 *  file would then be asserting its own opinion about what should be exempt. */
function exemptPaths(): string[] {
  const spec = readFileSync(
    join(import.meta.dirname, "..", "..", "..", "docs", "product", "03-api.md"),
    "utf8",
  );
  const exempt: string[] = [];
  for (const line of spec.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    // | method + path | purpose | rate-limited | cached |
    if (cells.length < 6 || cells[3] === "rate-limited" || cells[3]?.startsWith("---")) continue;
    if (cells[3] !== "no") continue;
    for (const match of cells[1]?.matchAll(/`(\/[^`]*)`/g) ?? []) exempt.push(match[1]);
  }
  return exempt;
}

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
  path.replace(/:[^/]+/g, "00000000-0000-4000-8000-000000000001");

describe("the rate limiter covers every route the app serves", () => {
  it("reads its two lists from the router and the spec, not from this file", () => {
    const routes = servedRoutes(app.getHttpAdapter().getInstance());
    const exempt = exemptPaths();

    // Positive preconditions. Both enumerations are parsers, and a parser that
    // silently returns nothing makes every assertion below vacuously true —
    // the M4/M5 failure mode. So each is pinned to what it must contain.
    expect(routes.length).toBeGreaterThanOrEqual(15);
    expect(routes.map((route) => route.path)).toEqual(
      expect.arrayContaining(["/query", "/ask", "/mcp", "/metrics", "/healthz", "/sessions/:id"]),
    );
    // The exempt parse must find the "no" rows AND must not swallow the "yes"
    // ones: an over-broad parse (every row exempt) would pass the whole suite
    // while asserting nothing at all.
    expect(exempt).toEqual(
      expect.arrayContaining(["/healthz", "/metrics", "/hooks", "/perf/budgets"]),
    );
    expect(exempt).not.toContain("/query");
    expect(exempt).not.toContain("/ask");
    expect(exempt).not.toContain("/mcp");
  });

  it("429s on every served route the spec does not exempt", async () => {
    const exempt = exemptPaths();
    const guarded = servedRoutes(app.getHttpAdapter().getInstance()).filter(
      (route) => !exempt.some((path) => route.path === path || route.path.startsWith(`${path}/`)),
    );
    // The route that started this: unguarded at the time of writing, and the
    // only one whose tools spend plan-billed model calls.
    expect(guarded.some((route) => route.path === "/mcp")).toBe(true);

    const unlimited: string[] = [];
    for (const route of guarded) {
      store.limit = 3; // /ask keeps its own 10/min window, hence 30 attempts
      const statuses = await hammer(route.method, concrete(route.path));
      if (!statuses.includes(429)) unlimited.push(`${route.method.toUpperCase()} ${route.path}`);
    }
    expect(unlimited).toEqual([]);
  }, 180_000);

  it("leaves the exempt routes alone, so the spec column is a decision not a gap", async () => {
    // The other direction: if everything 429'd, the check above would pass
    // while saying nothing about whether the guard is applied deliberately.
    // Both intake and liveness — a limiter on /hooks would drop telemetry
    // Claude Code cannot resend, and one on /healthz would make a probe look
    // like an outage.
    for (const path of ["/healthz", "/metrics"]) {
      store.limit = 3;
      expect(await hammer("get", path, 12)).not.toContain(429);
    }
  }, 60_000);

  it("answers a limited /mcp with the REST envelope, which an MCP client reads as a transport failure", async () => {
    // What the new guard actually does to a JSON-RPC caller was untested. The
    // suite's rule is "tool failures come back as results, not protocol errors"
    // (mcp.e2e.test.ts) and this deliberately does NOT follow it: the limiter
    // runs before any tool is chosen, so there is no tool to attribute a result
    // to, and the request is refused at the transport the same way a REST call
    // is. Asserted rather than assumed, because the alternative reading — that
    // /mcp should answer a JSON-RPC error object — is the kind of thing that
    // gets "fixed" later without anyone knowing which behaviour was intended.
    store.limit = 1;
    let limited: request.Response | undefined;
    for (let i = 0; i < 5 && limited === undefined; i++) {
      const response = await request(app.getHttpServer())
        .post("/mcp")
        .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      if (response.status === 429) limited = response;
    }
    expect(limited).toBeDefined();
    expect(limited?.body).toMatchObject({ error: { code: "RATE_LIMITED" } });
    expect(limited?.body.error.details).toMatchObject({ retryAfterSeconds: 60 });
    // Not a JSON-RPC envelope: no `jsonrpc`, no `id` echoed back. That is the
    // documented consequence, not an oversight.
    expect(limited?.body.jsonrpc).toBeUndefined();
  }, 60_000);

  it("serves every route the spec says is rate-limited, so a rename cannot hide one", () => {
    // The check above can only test routes that EXIST. A controller deleted or
    // a path renamed leaves the spec promising a limiter on something nothing
    // serves, and every assertion here stays green.
    const served = new Set(servedRoutes(app.getHttpAdapter().getInstance()).map((r) => r.path));
    const exempt = new Set(exemptPaths());
    const spec = readFileSync(
      join(import.meta.dirname, "..", "..", "..", "docs", "product", "03-api.md"),
      "utf8",
    );
    const promised: string[] = [];
    for (const line of spec.split("\n")) {
      const cells = line.split("|").map((cell) => cell.trim());
      if (cells.length < 6 || cells[3]?.startsWith("yes") !== true) continue;
      for (const match of cells[1]?.matchAll(/`(\/[^`]*)`/g) ?? [])
        if (!exempt.has(match[1])) promised.push(match[1]);
    }
    expect(promised.length).toBeGreaterThan(5);
    expect(promised.filter((path) => !served.has(path))).toEqual([]);
  });
});
