// HTTP-level e2e: boots the REAL Nest app and drives it over supertest.
// Service-level tests cannot see DI wiring failures, body-parser limits, or
// error-envelope mapping — every one of those broke while unit tests stayed
// green, which is exactly why this file exists.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { Pool } from "pg";
import { request as createRequest } from "node:http";
import { bootTestApp } from "./support.ts";
import { PG_POOL } from "../src/db.ts";

let app: INestApplication;
let pool: Pool;

beforeAll(async () => {
  const booted = await bootTestApp({ database: "saasparilla_http_test", redisDb: 14 });
  app = booted.app;
  pool = booted.pool;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const http = (): request.Agent => request(app.getHttpServer());

describe("the application boots", () => {
  it("resolves every provider and serves /healthz", async () => {
    // guards the DI defect that made the whole app unstartable while every
    // service-level test stayed green
    const res = await http().get("/healthz");
    expect([200, 503]).toContain(res.status);
    expect(res.body.info ?? res.body.details).toBeDefined();
  });
});

describe("the pool survives Postgres", () => {
  it("handles the idle-client 'error' event instead of dying with it", () => {
    // pg emits 'error' on every idle client it loses when Postgres restarts,
    // and an unhandled 'error' event is an uncaught exception: the M6
    // Postgres-down drill found the whole API process gone after a
    // `docker compose restart postgres`. A restart is maintenance.
    const appPool = app.get<Pool>(PG_POOL);
    expect(appPool.listenerCount("error")).toBeGreaterThan(0);
    expect(() =>
      appPool.emit("error", new Error("terminating connection due to administrator command")),
    ).not.toThrow();
  });
});

describe("POST /events", () => {
  const valid = {
    insertId: "http-1",
    type: "toolUsed",
    occurredAt: "2026-08-12T17:00:00Z",
    payload: { toolId: "vs-code" },
  };

  // The grammar, at the public door. `Date.parse` used to accept anything it
  // felt like and read a zone-less string as the SERVER's local time, while the
  // hook reducers read the same string as UTC — the four-hour divergence M6
  // pinned across the reduce pair and left on this endpoint. These cases run
  // under the suite's own zone, so a regression to Date.parse shows up as a
  // wrong stored instant rather than as nothing at all.
  it("reads a zone-less timestamp as UTC, not as the server's local time", async () => {
    const res = await http()
      .post("/events")
      .send({ ...valid, insertId: "tz-naive", occurredAt: "2026-08-12T17:00:00" });
    expect(res.status).toBe(202);
    const { rows } = await pool.query<{ occurred_at: Date }>(
      "select occurred_at from events where insert_id = $1",
      ["tz-naive"],
    );
    expect(rows[0]!.occurred_at.toISOString()).toBe("2026-08-12T17:00:00.000Z");
  });

  it("normalises an offset timestamp to the same instant", async () => {
    const res = await http()
      .post("/events")
      .send({ ...valid, insertId: "tz-offset", occurredAt: "2026-08-12T13:00:00-04:00" });
    expect(res.status).toBe(202);
    const { rows } = await pool.query<{ occurred_at: Date }>(
      "select occurred_at from events where insert_id = $1",
      ["tz-offset"],
    );
    expect(rows[0]!.occurred_at.toISOString()).toBe("2026-08-12T17:00:00.000Z");
  });

  it("rejects the date shapes both reducers deliberately reject", async () => {
    // `2026/08/12` and prose dates parse happily in JS and not in Python. An
    // endpoint that accepted them was writing rows no reducer could have made.
    for (const occurredAt of ["2026/08/12", "August 12, 2026 17:00:00", "not-a-date"]) {
      const res = await http()
        .post("/events")
        .send({ ...valid, insertId: `bad-${occurredAt}`, occurredAt });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION");
    }
  });

  it("202 { deduped: false } then { deduped: true }", async () => {
    const first = await http().post("/events").send(valid);
    expect(first.status).toBe(202);
    expect(first.body).toEqual({ deduped: false });

    const second = await http().post("/events").send(valid);
    expect(second.status).toBe(202);
    expect(second.body).toEqual({ deduped: true });

    const n = await pool.query("select count(*)::int as n from events where insert_id = $1", [
      "http-1",
    ]);
    expect(n.rows[0].n).toBe(1);
  });

  it("400 VALIDATION on a missing field", async () => {
    const res = await http().post("/events").send({ type: "x", occurredAt: "2026-08-12T17:00:00Z", payload: {} });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
    expect(res.body.error.message).toContain("insertId");
  });

  it("400 VALIDATION on a bad timestamp, naming what is valid", async () => {
    const res = await http()
      .post("/events")
      .send({ ...valid, insertId: "http-bad-ts", occurredAt: "yesterday" });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/ISO-8601/);
  });

  it("400 UNKNOWN_FIELD on an unexpected field", async () => {
    const res = await http().post("/events").send({ ...valid, insertId: "http-2", extra: 1 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("UNKNOWN_FIELD");
  });

  it("413 PAYLOAD_TOO_LARGE over 64 KB — with a declared length", async () => {
    const big = { ...valid, insertId: "http-big", payload: { blob: "x".repeat(70_000) } };
    const res = await http().post("/events").send(big);
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("rejects an oversize CHUNKED body (no content-length to trust)", async () => {
    // A chunked request declares no length, so a content-length check alone is
    // trivially bypassable. The parser enforces the cap on the stream instead:
    // it either answers 413 or severs the connection mid-upload. Both are a
    // rejection; what must never happen is the row landing in Postgres.
    const body = JSON.stringify({
      ...valid,
      insertId: "http-chunked",
      payload: { blob: "x".repeat(70_000) },
    });
    const server = app.getHttpServer() as import("node:http").Server;
    if (server.address() === null) await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as import("node:net").AddressInfo;
    const outcome = await new Promise<string>((resolve) => {
      const req = createRequest(
        {
          port,
          method: "POST",
          path: "/events",
          headers: { "content-type": "application/json", "transfer-encoding": "chunked" },
        },
        (res) => {
          res.resume();
          resolve(`status:${res.statusCode}`);
        },
      );
      req.on("error", (e: NodeJS.ErrnoException) => resolve(`error:${e.code}`));
      req.write(body);
      req.end();
    });
    expect(outcome === "status:413" || outcome.startsWith("error:")).toBe(true);

    const n = await pool.query("select count(*)::int as n from events where insert_id = $1", [
      "http-chunked",
    ]);
    expect(n.rows[0].n).toBe(0); // the oversize body never reached storage
  });

  it("does not 500 on a null byte (valid JSON, unstorable in Postgres)", async () => {
    const res = await http()
      .post("/events")
      .set("Content-Type", "application/json")
      .send(`{"insertId":"http-nul","type":"t","occurredAt":"2026-08-12T17:00:00Z","payload":{"s":"a\\u0000b"}}`);
    expect(res.status).toBe(202);
  });
});

describe("POST /hooks", () => {
  it("stores a reduced row and answers 200 {}", async () => {
    const res = await http()
      .post("/hooks")
      .send({
        hook_event_name: "PostToolUse",
        session_id: "sess-http",
        prompt_id: "p1",
        tool_use_id: "toolu_http_1",
        tool_name: "Edit",
        timestamp: "2026-08-12T17:05:00Z",
        tool_input: { file_path: "/secret.ts", content: "SECRET BODY" },
        tool_output: "SECRET OUTPUT",
      });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({});

    const row = await pool.query("select type, payload from events where insert_id = $1", [
      "toolu_http_1",
    ]);
    expect(row.rows[0].type).toBe("hook.postToolUse");
    const stored = JSON.stringify(row.rows[0].payload);
    expect(stored).not.toContain("SECRET BODY");
    expect(stored).not.toContain("SECRET OUTPUT");
    expect(stored).not.toContain("/secret.ts");
  });

  it("the response body never carries fields that could steer Claude Code", async () => {
    const res = await http().post("/hooks").send({ hook_event_name: "Stop", session_id: "s", prompt_id: "p" });
    expect(Object.keys(res.body)).toHaveLength(0);
    for (const steering of ["continue", "permissionDecision", "decision", "stopReason"])
      expect(res.body).not.toHaveProperty(steering);
  });

  it("a body with NO Content-Type is stored, not silently dropped", async () => {
    // express.json skips a body whose type it doesn't claim, so a sender that
    // forgot the header used to get a lying 200 while the event vanished. The
    // /hooks-scoped parser (type: () => true) now parses it regardless.
    // supertest always sets a Content-Type, so this goes over raw http.
    const server = app.getHttpServer() as import("node:http").Server;
    const { port } = server.address() as import("node:net").AddressInfo;
    const body = JSON.stringify({
      hook_event_name: "PostToolUse",
      session_id: "sess-noct",
      prompt_id: "p1",
      tool_use_id: "toolu_noct_1",
      tool_name: "Bash",
      timestamp: "2026-08-12T17:09:00Z",
    });
    const status = await new Promise<number>((resolve, reject) => {
      const req = createRequest({ port, method: "POST", path: "/hooks" }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end(body);
    });
    expect(status).toBe(200);
    const n = await pool.query("select count(*)::int as n from events where insert_id = $1", [
      "toolu_noct_1",
    ]);
    expect(n.rows[0].n).toBe(1); // the 200 told the truth
  });

  it("200 {} for an unrecognized-but-JSON body", async () => {
    const res = await http().post("/hooks").send({ something: "else" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
  });

  it("200 {} for a JSON array", async () => {
    const res = await http().post("/hooks").send([1, 2, 3]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
  });

  it("200 {} for a body with a null byte — never 5xx", async () => {
    const res = await http()
      .post("/hooks")
      .set("Content-Type", "application/json")
      .send(`{"hook_event_name":"PostToolUse","session_id":"s","tool_use_id":"toolu_nul","tool_name":"a\\u0000b"}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
  });

  it("a nested object on a keep-listed field cannot smuggle a body in", async () => {
    await http()
      .post("/hooks")
      .send({
        hook_event_name: "PostToolUse",
        session_id: "sess-http",
        tool_use_id: "toolu_nested",
        tool_name: { leak: "SMUGGLED PROMPT TEXT" },
        model: { deep: { deeper: "ALSO SMUGGLED" } },
      });
    const row = await pool.query("select payload from events where insert_id = $1", ["toolu_nested"]);
    const stored = JSON.stringify(row.rows[0].payload);
    expect(stored).not.toContain("SMUGGLED");
    expect(stored).not.toContain("ALSO SMUGGLED");
  });

  it("400 only when the body is not JSON at all", async () => {
    const res = await http()
      .post("/hooks")
      .set("Content-Type", "application/json")
      .send("not json at all");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
  });
});
