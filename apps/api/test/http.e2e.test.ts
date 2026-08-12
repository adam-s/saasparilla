// HTTP-level e2e: boots the REAL Nest app and drives it over supertest.
// Service-level tests cannot see DI wiring failures, body-parser limits, or
// error-envelope mapping — every one of those broke while unit tests stayed
// green, which is exactly why this file exists.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { json } from "express";
import { Pool } from "pg";
import Redis from "ioredis";
import { AppModule } from "../src/app.module.ts";
import { ApiErrorFilter } from "../src/common/errors.ts";
import { MAX_BODY_BYTES } from "../src/common/limits.ts";
import { migrate } from "../migrations/migrate.ts";
import { join } from "node:path";
import { request as createRequest } from "node:http";

const ADMIN_URL =
  process.env["DATABASE_URL"] ?? "postgresql://saas:saas@localhost:5434/saasparilla";
const TEST_DB = "saasparilla_http_test";
const TEST_URL = ADMIN_URL.replace(/\/[^/]+$/, `/${TEST_DB}`);
// Redis logical DB 14: db 0 is shared with the dev stack, whose BullMQ job
// scheduler would otherwise have this app's worker sweeping real transcripts
// into the test database.
const TEST_REDIS = `${(process.env["REDIS_URL"] ?? "redis://localhost:6381").replace(/\/\d+$/, "")}/14`;

let app: INestApplication;
let pool: Pool;

beforeAll(async () => {
  const admin = new Pool({ connectionString: ADMIN_URL });
  await admin.query(`drop database if exists ${TEST_DB}`);
  await admin.query(`create database ${TEST_DB}`);
  await admin.end();
  await migrate(TEST_URL, join(import.meta.dirname, "..", "migrations"));

  process.env["DATABASE_URL"] = TEST_URL;
  process.env["REDIS_URL"] = TEST_REDIS;
  process.env["INGEST_ENABLED"] = "false"; // no background sweeps during tests

  const redis = new Redis(TEST_REDIS);
  await redis.flushdb();
  await redis.quit();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication({ bodyParser: false });
  app.use(json({ limit: MAX_BODY_BYTES }));
  app.useGlobalFilters(new ApiErrorFilter());
  await app.init();

  pool = new Pool({ connectionString: TEST_URL });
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

describe("POST /events", () => {
  const valid = {
    insertId: "http-1",
    type: "toolUsed",
    occurredAt: "2026-08-12T17:00:00Z",
    payload: { toolId: "vs-code" },
  };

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
