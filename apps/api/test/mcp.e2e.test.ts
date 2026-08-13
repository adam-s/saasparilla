// The MCP plane, driven by a real MCP client over the real streamable-HTTP
// transport (§T12.3 AC: "tools listable via the MCP inspector, query_metrics
// returns rows identical to REST /query for the same body, regenerate_digest
// enqueues exactly one job").
//
// A real client rather than calling McpService directly, because the thing most
// likely to break is the wire: a schema the protocol rejects, a result shape no
// client can parse, a transport mounted on the wrong verb. Calling the service
// in-process would pass with all three broken.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import type { Pool } from "pg";
import type { Queue } from "bullmq";
import { getQueueToken } from "@nestjs/bullmq";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MockProvider } from "../src/llm/mock.provider.ts";
import { LLM_PROVIDER } from "../src/llm/provider.ts";
import { DIGEST_QUEUE } from "../src/queues.ts";
import { bootTestApp } from "./support.ts";

/** 03-api.md §MCP plane names these five. Written out rather than read from the
 *  implementation: a list derived from the code under test agrees with it by
 *  construction, including when the code is wrong. */
const SPEC_TOOLS = [
  "query_metrics",
  "list_sessions",
  "get_session",
  "get_digest",
  "regenerate_digest",
];

let app: INestApplication;
let pool: Pool;
let client: Client;
let digestQueue: Queue;

const SESSION = "00000000-0000-4000-8000-00000000cc01";

async function seed(db: Pool): Promise<void> {
  await db.query(
    `insert into projects (id, path, name)
     values ('p-mcp', 'Users.demo.Projects.driftwood', 'driftwood')`,
  );
  await db.query(
    `insert into sessions (id, project_id, title, model, git_branch, started_at, ended_at,
                           turn_count, input_tokens, output_tokens, cache_read_tokens,
                           cache_creation_tokens, est_cost_usd, shape, shape_evidence)
     values ($1, 'p-mcp', 'a session', 'claude-opus-5', 'main', '2026-05-04T10:00:00Z',
             '2026-05-04T10:10:00Z', 4, 1000, 500, 0, 0, 1.5, 'explore-heavy', '["fixture"]'::jsonb)`,
    [SESSION],
  );
  // A turn, so `get_session` has something to compare that is not an empty
  // list: the detail shape is session + turns + the tool calls inside them.
  await db.query(
    `insert into turns (session_id, idx, prompt_chars, started_at, ended_at, input_tokens, output_tokens)
     values ($1, 0, 42, '2026-05-04T10:00:00Z', '2026-05-04T10:05:00Z', 1000, 500)`,
    [SESSION],
  );
  await db.query(
    `insert into tool_calls (id, session_id, turn_idx, name, started_at, duration_ms, is_error)
     values ('mcp-t1', $1, 0, 'Bash', '2026-05-04T10:00:00Z', 60000, false)`,
    [SESSION],
  );
}

const QUERY_BODY = {
  metrics: ["sessions.count", "tokens.total"],
  groupBy: null,
  filters: [],
  timeDimension: { granularity: null, start: "2026-05-01", end: "2026-05-31" },
};

/** A tool's JSON result. Both fields are asserted to agree — a client reading
 *  the text and one reading the object must not see different data. */
async function callTool(name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as {
    content: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  const text = result.content.map((block) => block.text).join("");
  if (result.isError === true) return { error: text, isError: true as const };
  expect(result.structuredContent).toEqual(JSON.parse(text));
  return { data: JSON.parse(text) as Record<string, unknown>, isError: false as const };
}

beforeAll(async () => {
  ({ app, pool } = await bootTestApp({
    database: "saasparilla_mcp_e2e",
    redisDb: 4, // next free DOWN from 15; registry in support.ts
    // LLM_PROVIDER pinned to none AND a mock injected: the env keeps the
    // resolver from finding a real `claude` on PATH, the injected provider is
    // what makes the feature available. `llm: true` here, without a live model.
    env: { DIGEST_ENABLED: "false", LLM_PROVIDER: "none", TZ: "UTC" },
    overrides: [{ provide: LLM_PROVIDER, useValue: new MockProvider() }],
    seed,
  }));
  digestQueue = app.get<Queue>(getQueueToken(DIGEST_QUEUE));

  const url = new URL("/mcp", await app.getUrl());
  client = new Client({ name: "mcp-e2e", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(url));
}, 120_000);

afterAll(async () => {
  await client.close();
  await app.close();
  await pool.end();
});

describe("the MCP tool list", () => {
  it("advertises exactly the five tools the spec names", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...SPEC_TOOLS].sort());
  });

  it("gives every tool a description and an object input schema", async () => {
    const { tools } = await client.listTools();
    for (const tool of tools) {
      // Descriptions are read by a model, so "present" is the floor, not the
      // bar: a one-word description passes a truthiness check and helps nobody.
      expect(tool.description!.length).toBeGreaterThan(80);
      expect(tool.inputSchema.type).toBe("object");
    }
  });

  it("publishes the SAME query schema the REST plane documents", async () => {
    // Two audiences, one schema (query.schema.ts). If they ever diverge, an
    // MCP client and a Swagger reader are being told different contracts.
    const { tools } = await client.listTools();
    const mcpSchema = tools.find((tool) => tool.name === "query_metrics")!.inputSchema;
    const spec = await request(app.getHttpServer()).get("/api-docs-json").expect(200);
    const restSchema = spec.body.paths["/query"].post.requestBody.content["application/json"].schema;
    expect(mcpSchema).toEqual(restSchema);
  });

  it("names the timezone it buckets in", async () => {
    // The one thing an MCP client cannot see and that silently changes every
    // answer: two processes on the same database, at the same watermark, return
    // different totals for the same July if their timezones differ. Found on
    // the live stdio smoke, where it read like a data bug (1664 vs 1662).
    const { tools } = await client.listTools();
    const description = tools.find((tool) => tool.name === "query_metrics")!.description!;
    const rest = await request(app.getHttpServer()).post("/query").send(QUERY_BODY).expect(200);
    expect(rest.body.annotations.timezone).toBe("UTC"); // pinned by this suite's env
    expect(description).toContain(`bucketed in ${rest.body.annotations.timezone}`);
  });

  it("names every catalog metric in the query tool's description", async () => {
    // Enumerated from the catalog: an MCP client cannot call /metadata/metrics,
    // so a metric missing from the description is a metric no caller can find.
    const { tools } = await client.listTools();
    const description = tools.find((tool) => tool.name === "query_metrics")!.description!;
    const catalog = await request(app.getHttpServer()).get("/metadata/metrics").expect(200);
    expect(catalog.body.metrics.length).toBeGreaterThan(0);
    for (const metric of catalog.body.metrics)
      expect(description).toContain(`${metric.id} (${metric.unit})`);
  });
});

describe("read tools agree with the REST plane", () => {
  it("query_metrics returns rows identical to POST /query for the same body", async () => {
    const rest = await request(app.getHttpServer()).post("/query").send(QUERY_BODY).expect(200);
    const { data } = await callTool("query_metrics", QUERY_BODY);

    // Positive precondition first: every comparison below is satisfied by two
    // empty results agreeing with each other.
    expect(rest.body.rows).toEqual([{ "sessions.count": 1, "tokens.total": 1500 }]);
    // The whole envelope, not just rows — annotations carry the units and the
    // timezone, and an MCP caller that got different ones would be misreading
    // the same numbers.
    expect(data).toEqual(rest.body);
  });

  it("list_sessions returns the same page as GET /sessions", async () => {
    const rest = await request(app.getHttpServer()).get("/sessions?limit=10").expect(200);
    const { data } = await callTool("list_sessions", { limit: 10 });
    expect(rest.body.sessions).toHaveLength(1);
    expect(data).toEqual(rest.body);
  });

  it("get_session returns the same detail as GET /sessions/:id", async () => {
    const rest = await request(app.getHttpServer()).get(`/sessions/${SESSION}`).expect(200);
    const { data } = await callTool("get_session", { id: SESSION });
    expect(rest.body.turns.length).toBeGreaterThan(0);
    expect(data).toEqual(rest.body);
  });

  it("get_digest returns null when none exists, then the stored digest", async () => {
    await pool.query("delete from digests");
    expect((await callTool("get_digest")).data).toEqual({ digest: null });

    await pool.query(
      `insert into digests (week_start, body_md, model, prompt_version, input_summary)
       values ('2026-05-04', '- a bullet', 'm', 'digest@3', '{}'::jsonb)`,
    );
    const rest = await request(app.getHttpServer()).get("/digest/latest").expect(200);
    expect((await callTool("get_digest")).data).toEqual(rest.body);
  });
});

describe("tool failures come back as results, not protocol errors", () => {
  it("returns the validator's own message for a bad query", async () => {
    const result = await callTool("query_metrics", { ...QUERY_BODY, metrics: ["nope"] });
    expect(result.isError).toBe(true);
    // The message the REST plane would have given, verbatim — so a model
    // correcting itself reads the same wording a developer would.
    expect(result.error).toContain('Unknown metric id "nope"');
    expect(result.error).toContain("Valid ids: sessions.count");
  });

  it("rejects an unknown session id as a result, not a thrown request", async () => {
    const result = await callTool("get_session", { id: "not-a-uuid" });
    expect(result.isError).toBe(true);
  });

  it("raises a PROTOCOL error for a tool that does not exist", async () => {
    // The distinction matters: an unknown tool is the client's mistake and
    // belongs to the client, while a bad argument is the model's and belongs in
    // the transcript where the model can read it.
    await expect(client.callTool({ name: "drop_database", arguments: {} })).rejects.toThrow(
      /Unknown tool 'drop_database'/,
    );
  });
});

describe("regenerate_digest — the one write verb", () => {
  it("fails, and enqueues nothing, when no provider is available", async () => {
    // Its OWN app, with no provider injected — the real no-provider state,
    // rather than a service mutated at runtime. Availability is decided in the
    // LlmService constructor, so a provider swapped afterwards changes what a
    // call would DO without changing what the flag says: a fake red.
    const bare = await bootTestApp({
      database: "saasparilla_mcp_no_llm",
      redisDb: 3, // its own; bootTestApp flushes, and db 4 is in use above
      env: { DIGEST_ENABLED: "false", LLM_PROVIDER: "none", TZ: "UTC" },
    });
    const bareClient = new Client({ name: "mcp-e2e-bare", version: "0.0.0" });
    try {
      await bareClient.connect(
        new StreamableHTTPClientTransport(new URL("/mcp", await bare.app.getUrl())),
      );
      const queue = bare.app.get<Queue>(getQueueToken(DIGEST_QUEUE));

      const result = (await bareClient.callTool({
        name: "regenerate_digest",
        arguments: {},
      })) as { content: { text: string }[]; isError?: boolean };
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("No LLM provider is available");
      expect(await queue.getJobCountByTypes("waiting", "active", "delayed")).toBe(0);
    } finally {
      await bareClient.close();
      await bare.app.close();
      await bare.pool.end();
    }
  }, 60_000);

  it("enqueues exactly one job when a provider is available", async () => {
    await digestQueue.obliterate({ force: true });

    const { data, isError } = await callTool("regenerate_digest");
    expect(isError).toBe(false);
    expect(data).toMatchObject({ queued: true });
    // Exactly one — the AC's word. A tool that enqueued two would still look
    // successful to its caller, and would spend two model calls.
    expect(await digestQueue.getJobCountByTypes("waiting", "active", "delayed")).toBe(1);
  });

  it("is the only tool that is not read-only, and says so in its annotations", async () => {
    const { tools } = await client.listTools();
    const writers = tools.filter((tool) => tool.annotations?.readOnlyHint !== true);
    // The REST/MCP asymmetry, asserted rather than described: exactly one write
    // verb, and it is the one with no REST equivalent.
    expect(writers.map((tool) => tool.name)).toEqual(["regenerate_digest"]);
  });
});
