// POST /ask over real HTTP, with the model behind the WHOLE application.
//
// The provider is swapped at the DI token, not by hand-building AskService, so
// the guard, the validation, the error filter and the controller are all in the
// path — and so nothing in this file can reach a live model even if the machine
// has `claude` on PATH (the env pins LLM_PROVIDER=none as a second lock; the
// injected mock is what makes the feature available).
//
// The 503 path is NOT re-tested here: query.e2e.test.ts asserts it for a server
// with no provider, and llm.e2e.test.ts asserts it for a server whose named
// provider failed to initialise. Both are the states this file cannot be in.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import type { Pool } from "pg";
import { ASK_LIMIT, UNTRANSLATABLE } from "../src/llm/ask.service.ts";
import { MockProvider } from "../src/llm/mock.provider.ts";
import type { CompleteOptions, Completion, LlmProvider } from "../src/llm/provider.ts";
import { LLM_PROVIDER } from "../src/llm/provider.ts";
import { bootTestApp } from "./support.ts";

/** One provider object for the app's whole life, re-scripted per test. The
 *  indirection exists because DI overrides are fixed at boot and each test
 *  needs its own call log. */
class Scripted implements LlmProvider {
  readonly name = "claude-cli" as const;
  inner = new MockProvider();
  complete(prompt: string, options?: CompleteOptions): Promise<Completion> {
    return this.inner.complete(prompt, options);
  }
}

const model = new Scripted();
let app: INestApplication;
let pool: Pool;

const SESSION = "00000000-0000-4000-8000-00000000aa01";
// Content the model must never see. Both are real egress risks: a session title
// is user prose, a tool_call file_path is a filesystem path.
const SECRET_TITLE = "SECRET-SESSION-TITLE-refactor-the-billing-code";
const SECRET_PATH = "/Users/demo/Projects/driftwood/src/secret-file.ts";

async function seed(db: Pool): Promise<void> {
  await db.query(
    `insert into projects (id, path, name)
     values ('p-ask', 'Users.demo.Projects.driftwood', 'driftwood')`,
  );
  await db.query(
    `insert into sessions (id, project_id, title, model, git_branch, started_at, ended_at,
                           turn_count, input_tokens, output_tokens, cache_read_tokens,
                           cache_creation_tokens, est_cost_usd, shape, shape_evidence)
     values ($1, 'p-ask', $2, 'claude-opus-5', 'main', '2026-05-04T10:00:00Z',
             '2026-05-04T10:10:00Z', 4, 1000, 500, 0, 0, 1.5, 'explore-heavy', '["fixture"]'::jsonb)`,
    [SESSION, SECRET_TITLE],
  );
  await db.query(
    `insert into tool_calls (id, session_id, turn_idx, name, file_path, started_at, duration_ms, is_error)
     values ('ask-t1', $1, 0, 'Read', $2, '2026-05-04T10:00:00Z', 60000, false)`,
    [SESSION, SECRET_PATH],
  );
}

const DRAFT = {
  metrics: ["sessions.count", "tokens.total"],
  groupBy: null,
  timeDimension: { granularity: null, start: "2026-05-01", end: "2026-05-31" },
  filters: [],
};

beforeAll(async () => {
  ({ app, pool } = await bootTestApp({
    database: "saasparilla_ask_e2e",
    redisDb: 6, // next free DOWN from 15; see the registry in support.ts
    env: { DIGEST_ENABLED: "false", LLM_PROVIDER: "none", TZ: "UTC" },
    overrides: [{ provide: LLM_PROVIDER, useValue: model }],
    seed,
  }));
}, 120_000);

afterAll(async () => {
  await app.close();
  await pool.end();
});

const http = () => request(app.getHttpServer());
const audit = async () =>
  (
    await pool.query<{ prompt_version: string; ok: boolean }>(
      "select prompt_version, ok from llm_calls where feature = 'ask' order by id",
    )
  ).rows;

const script = async (...scripts: ConstructorParameters<typeof MockProvider>) => {
  await pool.query("delete from llm_calls");
  model.inner = new MockProvider(...scripts);
  return model.inner;
};

describe("POST /ask", () => {
  it("answers with the answer, the executed query, and the rows behind it", async () => {
    const provider = await script({ structured: DRAFT }, { text: "  One session, 1500 tokens.  " });

    const response = await http().post("/ask").send({ question: "how busy was May?" }).expect(200);

    expect(response.body.answer).toBe("One session, 1500 tokens."); // trimmed
    // The query shown to the user is the one the SERVER ran, with our page-size
    // fields — not the model's draft. 04-web-app.md renders this verbatim.
    expect(response.body.query).toEqual({ ...DRAFT, limit: ASK_LIMIT, cursor: null, fresh: false });
    expect(response.body.rows).toEqual([{ "sessions.count": 1, "tokens.total": 1500 }]);

    // Two calls, in the two roles, and both audited — the translation and the
    // wording are separable failures, so the audit must say which one ran.
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[0]!.options.schema).toBeDefined();
    expect(provider.calls[1]!.options.schema).toBeUndefined();
    expect(await audit()).toEqual([
      { prompt_version: "ask@1", ok: true },
      { prompt_version: "answer@1", ok: true },
    ]);
  });

  it("never sends a session title or a file path to the model", async () => {
    const provider = await script({ structured: DRAFT }, { text: "An answer." });
    await http().post("/ask").send({ question: "how busy was May?" }).expect(200);

    // The privacy boundary on the NEW egress path, asserted where it can fail:
    // the prompts themselves. The fixture contains both strings, so a query
    // that leaked one would carry it here.
    const sent = provider.calls.map((call) => call.prompt).join("\n");
    expect(sent).not.toContain(SECRET_TITLE);
    expect(sent).not.toContain(SECRET_PATH);
    // Positive precondition: the rows really did reach the wording call, so the
    // two assertions above are about a prompt with content in it.
    expect(sent).toContain('"sessions.count":1');
  });

  it("re-prompts ONCE with the validator's own words, and succeeds", async () => {
    const provider = await script(
      { structured: { ...DRAFT, metrics: ["tokens.spent"] } }, // not a catalog id
      { structured: DRAFT },
      { text: "Recovered." },
    );

    const response = await http().post("/ask").send({ question: "how busy was May?" }).expect(200);
    expect(response.body.answer).toBe("Recovered.");
    expect(provider.calls).toHaveLength(3);

    // The correction carries the validator's message, which already lists what
    // IS valid — so the two halves cannot drift apart: reword the validator and
    // the model is corrected in the new wording.
    expect(provider.calls[1]!.prompt).toContain("Your previous answer was rejected:");
    expect(provider.calls[1]!.prompt).toContain('Unknown metric id "tokens.spent"');
    expect(provider.calls[1]!.prompt).toContain("Valid ids: sessions.count");

    // The failed attempt is audited too: three rows, and the first is the one
    // that explains a slow ask.
    expect(await audit()).toEqual([
      { prompt_version: "ask@1", ok: true },
      { prompt_version: "ask@1", ok: true },
      { prompt_version: "answer@1", ok: true },
    ]);
  });

  it("422s with the spec's wording when the re-prompt fails too — and stops there", async () => {
    const provider = await script(
      { structured: { ...DRAFT, metrics: ["nope"] } },
      { structured: { ...DRAFT, metrics: ["still-nope"] } },
    );

    const response = await http().post("/ask").send({ question: "how busy was May?" });

    // 422, not 400: the CLIENT's request was fine. Quoted from 03-api.md
    // verbatim — the panel renders this message to the user unchanged.
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe("VALIDATION");
    expect(response.body.error.message).toBe(UNTRANSLATABLE);
    // Two attempts, then stop. A third would be a third model call the spec's
    // budget does not have, and an unscripted MockProvider call would throw
    // rather than answer — so this is a cap, not a hope.
    expect(provider.calls).toHaveLength(2);
    expect(await audit()).toHaveLength(2);
  });

  it("does not let the model widen its own budget", async () => {
    await script(
      { structured: { ...DRAFT, limit: 500, cursor: "junk", fresh: true } },
      { text: "An answer." },
    );

    const response = await http().post("/ask").send({ question: "how busy was May?" }).expect(200);
    // A model that could set limit/fresh could make one question cost a full
    // uncached table scan. These three fields are always ours.
    expect(response.body.query.limit).toBe(ASK_LIMIT);
    expect(response.body.query.cursor).toBeNull();
    expect(response.body.query.fresh).toBe(false);
  });
});

describe("POST /ask rate limit", () => {
  it("allows 10 a minute and then 429s, whatever the global limit is", async () => {
    // Its own app: the counter is in-process (LruTtl in RateLimitStore), so the
    // requests above would otherwise be inside this window. The global limit is
    // raised to prove the 10 is /ask's OWN, per 03-api.md — not the default
    // leaking through.
    const own = await bootTestApp({
      database: "saasparilla_ask_ratelimit",
      // Its OWN logical db: bootTestApp flushes, and flushing db 6 would wipe
      // the still-running app above out from under the tests that follow it.
      redisDb: 5,
      env: {
        DIGEST_ENABLED: "false",
        LLM_PROVIDER: "none",
        TZ: "UTC",
        RATE_LIMIT_PER_MIN: "1000",
      },
      overrides: [{ provide: LLM_PROVIDER, useValue: model }],
    });
    try {
      // 10 asks' worth of scripts, and not one more: an 11th that reached the
      // controller would throw "unscripted call" instead of 429ing.
      const scripts = Array.from({ length: 10 }, () => [
        { structured: DRAFT },
        { text: "An answer." },
      ]).flat();
      model.inner = new MockProvider(...scripts);

      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) {
        const response = await request(own.app.getHttpServer())
          .post("/ask")
          .send({ question: `question ${i}` });
        statuses.push(response.status);
        if (i === 10) {
          expect(response.body.error.code).toBe("RATE_LIMITED");
          expect(response.headers["retry-after"]).toBe("60");
        }
      }
      expect(statuses).toEqual([...Array<number>(10).fill(200), 429]);
    } finally {
      await own.app.close();
      await own.pool.end();
    }
  }, 60_000);
});
