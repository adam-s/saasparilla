// The LLM plane against a real database and a real Nest app.
//
// The audit row is the reason this is an e2e and not a unit test with a fake
// pool: a fake pool agrees with whatever INSERT you hand it, so a column that
// does not exist, a NOT NULL that is violated, or a type that does not cast
// all pass. Only Postgres can refuse. (M6's lesson, applied: every
// third-party call gets one run against the real dependency.)
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import type { Pool } from "pg";
import { LlmService } from "../src/llm/llm.service.ts";
import { MockProvider } from "../src/llm/mock.provider.ts";
import { LlmError } from "../src/llm/provider.ts";
import { bootTestApp } from "./support.ts";

let app: INestApplication;
let pool: Pool;

beforeAll(async () => {
  // Redis db 10 is the drills'; 9 is the next free one DOWN from 15.
  // LLM_PROVIDER is PINNED so the feature-flag assertions do not depend on
  // whether the machine running the suite happens to have `claude` on PATH.
  ({ app, pool } = await bootTestApp({
    database: "saasparilla_llm_e2e",
    redisDb: 9,
    // TZ pinned so `timezone` below is a constant, not the CI box's zone.
    env: { LLM_PROVIDER: "claude-cli", TZ: "UTC" },
  }));
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

const rows = async () =>
  (
    await pool.query<{
      feature: string;
      prompt_version: string;
      provider: string;
      model: string | null;
      input_tokens: number | null;
      output_tokens: number | null;
      ok: boolean;
      error: string | null;
      latency_ms: number;
    }>("select * from llm_calls order by id")
  ).rows;

describe("llm_calls audit", () => {
  it("writes a row on success, with the tokens and model the provider reported", async () => {
    await pool.query("delete from llm_calls");
    const service = new LlmService(pool, new MockProvider({ text: "hi", model: "m", outputTokens: 42 }));
    await service.call({ feature: "digest", promptVersion: "digest@1" }, "prompt");

    const [row] = await rows();
    expect(row).toMatchObject({
      feature: "digest",
      prompt_version: "digest@1",
      model: "m",
      output_tokens: 42,
      ok: true,
      error: null,
    });
    expect(row!.latency_ms).toBeGreaterThanOrEqual(0);
  });

  it("writes a row on FAILURE too — the row you most want when a digest is missing", async () => {
    await pool.query("delete from llm_calls");
    const service = new LlmService(pool, new MockProvider({ error: new LlmError("model said no") }));
    await expect(
      service.call({ feature: "ask", promptVersion: "ask@1" }, "prompt"),
    ).rejects.toThrow("model said no");

    const [row] = await rows();
    expect(row).toMatchObject({ feature: "ask", ok: false });
    expect(row!.error).toContain("model said no");
    // No completion, so nothing to claim about tokens. Null, not zero.
    expect(row!.input_tokens).toBeNull();
  });

  it("never stores the prompt", async () => {
    await pool.query("delete from llm_calls");
    const secret = "SECRET-PROMPT-BODY-do-not-store";
    const service = new LlmService(pool, new MockProvider({ text: "ok" }));
    await service.call({ feature: "digest", promptVersion: "digest@1" }, secret);

    // The privacy boundary as a check, not a promise: the table has no column
    // for a body, and this fails loudly if one is ever added and filled.
    const all = JSON.stringify(await rows());
    expect(all).not.toContain(secret);
  });

  it("does not let an audit-write failure mask the caller's own error", async () => {
    const broken = {
      query: async () => {
        throw new Error("audit table is gone");
      },
    } as unknown as Pool;
    const service = new LlmService(broken, new MockProvider({ error: new LlmError("real cause") }));
    // The caller must see "real cause", not "audit table is gone" — otherwise
    // a logging fault reads as a model fault and is debugged in the wrong place.
    await expect(service.call({ feature: "ask", promptVersion: "ask@1" }, "p")).rejects.toThrow(
      "real cause",
    );
  });
});

describe("GET /metadata/features", () => {
  it("reports the provider the service actually resolved", async () => {
    // This app booted with LLM_PROVIDER=claude-cli, so the flag must be ON and
    // must name that provider — the wiring test, proving /metadata/features
    // reads the SERVICE rather than resolving a second time.
    const response = await request(app.getHttpServer()).get("/metadata/features").expect(200);
    expect(response.body).toEqual({ llm: true, llmProvider: "claude-cli", timezone: "UTC" });
  });

  it("reports anthropic-api as LIVE when a key is present — the third state", async () => {
    // The gate line says "all three provider states". Until now the suite
    // asserted claude-cli/true and none/false twice: anthropic-api with no key
    // resolves to `none`, so it demonstrated the DEGRADE path, not the third
    // state. anthropic-api.provider.ts's own header says the adapter exists so
    // the three states "are real rather than two states and a flag that lies",
    // and this was the one that was not checked.
    //
    // The key is fake and no call is made: `fromEnv()` only constructs a
    // client, so this boots a live-looking provider without reaching the network
    // — which is also why it cannot spend against the plan budget.
    const third = await bootTestApp({
      database: "saasparilla_llm_e2e_key",
      redisDb: 9,
      env: {
        LLM_PROVIDER: "anthropic-api",
        ANTHROPIC_API_KEY: "sk-ant-not-a-real-key-for-boot-only",
        TZ: "UTC",
      },
    });
    try {
      const response = await request(third.app.getHttpServer())
        .get("/metadata/features")
        .expect(200);
      expect(response.body).toEqual({
        llm: true,
        llmProvider: "anthropic-api",
        timezone: "UTC",
      });
    } finally {
      await third.app.close();
      await third.pool.end();
    }
  });

  it("degrades to none when the named provider cannot be initialised", async () => {
    // The third state, over real HTTP: anthropic-api asked for, no key
    // present. Booting must SUCCEED with the feature off — an API that
    // refuses to start because an optional panel is misconfigured is a far
    // worse failure than two hidden panels, and the flag stays exact
    // ("llm" means this process can actually reach a provider).
    const second = await bootTestApp({
      database: "saasparilla_llm_e2e_nokey",
      redisDb: 9,
      env: { LLM_PROVIDER: "anthropic-api", ANTHROPIC_API_KEY: "", TZ: "UTC" },
    });
    try {
      const response = await request(second.app.getHttpServer())
        .get("/metadata/features")
        .expect(200);
      expect(response.body).toEqual({ llm: false, llmProvider: "none", timezone: "UTC" });
      // …and /ask says so rather than 500ing on a null provider.
      const ask = await request(second.app.getHttpServer()).post("/ask").send({ question: "hi" });
      expect(ask.status).toBe(503);
      expect(ask.body.error.code).toBe("LLM_UNAVAILABLE");
    } finally {
      await second.app.close();
      await second.pool.end();
    }
  });
});

describe("GET /digest/latest", () => {
  it("is 200 with a null digest when none exists — never a 404", async () => {
    await pool.query("delete from digests");
    const response = await request(app.getHttpServer()).get("/digest/latest").expect(200);
    expect(response.body).toEqual({ digest: null });
  });

  it("reports the stored week whatever zone the PROCESS is in", async () => {
    // A Postgres DATE is a calendar date. node-postgres used to parse it into a
    // JS Date at LOCAL midnight, and reading that back through
    // `toISOString().slice(0, 10)` returned the day BEFORE for any server east
    // of UTC — 2026-08-03 read as 2026-08-02 under Asia/Tokyo. db.ts now keeps
    // the column a string, so the process zone cannot reach this value at all;
    // flipping TZ around the request is how that is asserted rather than
    // asserted-about.
    await pool.query("delete from digests");
    await pool.query(
      `insert into digests (week_start, body_md, model, prompt_version, input_summary)
       values ('2026-08-03', 'body', 'm', 'digest@4', '{}'::jsonb)`,
    );
    const original = process.env["TZ"];
    try {
      for (const zone of ["UTC", "Asia/Tokyo", "Pacific/Kiritimati", "Pacific/Niue"]) {
        process.env["TZ"] = zone;
        const response = await request(app.getHttpServer()).get("/digest/latest").expect(200);
        expect(response.body.digest.weekStart).toBe("2026-08-03");
      }
    } finally {
      process.env["TZ"] = original;
    }
  });

  it("returns the newest week, formatted as the UTC day it is", async () => {
    await pool.query("delete from digests");
    for (const week of ["2026-07-27", "2026-08-03"])
      await pool.query(
        `insert into digests (week_start, body_md, model, prompt_version, input_summary)
         values ($1, $2, 'm', 'digest@1', '{}'::jsonb)`,
        [week, `body for ${week}`],
      );

    const response = await request(app.getHttpServer()).get("/digest/latest").expect(200);
    // A DATE column read through toISOString() in any zone west of UTC reports
    // the Sunday before. This asserts the Monday that was stored.
    expect(response.body.digest.weekStart).toBe("2026-08-03");
    expect(response.body.digest.bodyMd).toBe("body for 2026-08-03");
  });
});
