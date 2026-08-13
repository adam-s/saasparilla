// The /ask eval set (evals/ask-evals.json), run against a real database, the
// real validator, the real executor — and a MOCKED model, which is what
// 06-verification.md §LLM asks for.
//
// The division of labour is deliberate and worth stating, because a mocked eval
// invites the question "what does this prove?":
//
//  * whether the MODEL picks the right query is a live question, and the M8
//    smoke spends one sanctioned round-trip on it (`pnpm ask`);
//  * whether the right query still WORKS is a regression question, and it is
//    the one that breaks silently — a metric renamed, a groupBy withdrawn, a
//    date semantic moved. That is what runs here, ten shapes at a time.
//
// So each case scripts the model with the shape a correct translation produces
// and then asserts the server's half end to end: the body is accepted, the rows
// come back, the rows CONTAIN the facts the question asked about, and exactly
// two model calls are spent.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import type { Pool } from "pg";
import { AskService, ASK_LIMIT } from "../src/llm/ask.service.ts";
import { LlmService } from "../src/llm/llm.service.ts";
import { MockProvider } from "../src/llm/mock.provider.ts";
import { QueryService } from "../src/query/query.service.ts";
import { bootTestApp } from "./support.ts";

interface EvalCase {
  id: string;
  question: string;
  query: {
    metrics: string[];
    groupBy: string | null;
    timeDimension: { granularity: string | null; start: string; end: string };
    filters: { field: string; op: string; value: string }[];
  };
  expect: { rows: number; answerEvidence: string[] };
}

const EVALS = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "..", "..", "evals", "ask-evals.json"), "utf8"),
) as { cases: EvalCase[] };

let app: INestApplication;
let pool: Pool;
let queries: QueryService;

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// The fixture week is 2026-05-04 … 2026-05-10 (a Monday week, so `week`
// bucketing lands on the 4th). Numbers are chosen so every eval's evidence is
// a value only the right query produces: 6400 tokens is driftwood's week and no
// other subtotal, 0.25 is 2 errors in 8 calls and not a rounding of anything
// else, 4 is the main-branch session count.
async function seed(db: Pool): Promise<void> {
  await db.query(
    `insert into projects (id, path, name) values
       ('p-driftwood', 'Users.demo.Projects.driftwood', 'driftwood'),
       ('p-quiet',    'Users.demo.Projects.quiet',    'quiet')`,
  );
  // n, project, startedAt, model, branch, shape, input, output, cost, turns
  const sessions: [number, string, string, string, string, string, number, number, number, number][] =
    [
      [1, "p-driftwood", "2026-05-04T10:00:00Z", "claude-opus-5", "main", "explore-heavy", 1000, 500, 1.5, 6],
      [2, "p-driftwood", "2026-05-05T10:00:00Z", "claude-opus-5", "main", "explore-heavy", 2000, 700, 2.5, 8],
      [3, "p-driftwood", "2026-05-06T10:00:00Z", "claude-sonnet-5", "feature/ask", "one-shot", 1500, 300, 1.0, 2],
      [4, "p-quiet", "2026-05-07T10:00:00Z", "claude-sonnet-5", "main", "one-shot", 100, 50, 0.25, 1],
      [6, "p-driftwood", "2026-05-08T10:00:00Z", "claude-opus-5", "main", "explore-heavy", 300, 100, 0.3, 3],
      // Later in May, so the week-by-week case has a second bucket — and so the
      // week-scoped cases have something they must EXCLUDE.
      [5, "p-driftwood", "2026-05-20T10:00:00Z", "claude-opus-5", "main", "delegation-heavy", 800, 200, 0.75, 4],
    ];
  for (const [n, project, startedAt, model, branch, shape, input, output, cost, turns] of sessions)
    await db.query(
      `insert into sessions (id, project_id, title, model, git_branch, started_at, ended_at,
                             turn_count, input_tokens, output_tokens, cache_read_tokens,
                             cache_creation_tokens, est_cost_usd, shape, shape_evidence)
       values ($1,$2,$3,$4,$5,$6,$6::timestamptz + interval '10 min',$7,$8,$9,0,0,$10,$11,'["fixture"]'::jsonb)`,
      [uuid(n), project, `session ${n}`, model, branch, startedAt, turns, input, output, cost, shape],
    );

  // 8 calls in the fixture week, 2 of them errors ⇒ tools.error_rate 0.25 exactly.
  // Focus time per day: 05-04 = 90s merged + 30s floor = 120; 05-05 = 120 + 60
  // (disjoint, five minutes apart) = 180; the other three days 30 each.
  await db.query(
    `insert into tool_calls (id, session_id, turn_idx, name, started_at, duration_ms, is_error) values
       ('t1', $1, 0, 'Bash', '2026-05-04T10:00:00Z', 60000,  false),
       ('t2', $1, 0, 'Read', '2026-05-04T10:00:30Z', 60000,  false),
       ('t3', $1, 1, 'Edit', '2026-05-04T10:05:00Z', null,   true),
       ('t4', $2, 0, 'Bash', '2026-05-05T10:00:00Z', 120000, false),
       ('t5', $2, 1, 'Grep', '2026-05-05T10:05:00Z', 60000,  true),
       ('t6', $3, 0, 'Read', '2026-05-06T10:00:00Z', 30000,  false),
       ('t7', $4, 0, 'Bash', '2026-05-07T10:00:00Z', 30000,  false),
       ('t8', $5, 0, 'Read', '2026-05-08T10:00:00Z', 30000,  false),
       ('t9', $6, 0, 'Bash', '2026-05-20T10:00:00Z', 60000,  false)`,
    [uuid(1), uuid(2), uuid(3), uuid(4), uuid(6), uuid(5)],
  );
}

beforeAll(async () => {
  ({ app, pool } = await bootTestApp({
    database: "saasparilla_ask_evals",
    // Redis db 7: the next free one DOWN from 15 (8 is digest, 9 llm).
    redisDb: 7,
    // TZ pinned: `/query` buckets in the server timezone, and a machine west of
    // UTC would otherwise file the 10:00Z sessions on the previous calendar day
    // and shift every expected row count by one.
    env: { DIGEST_ENABLED: "false", LLM_PROVIDER: "none", TZ: "UTC" },
    seed,
  }));
  queries = app.get(QueryService);
}, 120_000);

afterAll(async () => {
  await app.close();
  await pool.end();
});

/** An AskService whose model is scripted: a structured draft, then the wording.
 *  The service is built directly rather than pulled from the container because
 *  the container's LlmService has no provider (LLM_PROVIDER=none above) — the
 *  suite must not be able to reach a real model even by accident. */
function scripted(draft: unknown, answer = "The scripted answer.") {
  const provider = new MockProvider({ structured: draft }, { text: answer });
  return { provider, service: new AskService(queries, new LlmService(pool, provider)) };
}

describe("the /ask eval set", () => {
  it("has the ten cases the spec names, with unique ids", () => {
    // Enumerated from the file, not from a count written here: a case deleted
    // during a red run would otherwise reduce the set silently.
    expect(EVALS.cases).toHaveLength(10);
    expect(new Set(EVALS.cases.map((c) => c.id)).size).toBe(10);
  });

  it.each(EVALS.cases.map((c) => [c.id, c] as const))("%s", async (_id, testCase) => {
    const { provider, service } = scripted(testCase.query);
    const result = await service.ask(testCase.question);

    // 1. The expected shape survived validation unchanged, and the page-size
    //    fields are OURS — a model cannot widen its own budget.
    expect(result.query).toEqual({
      ...testCase.query,
      limit: ASK_LIMIT,
      cursor: null,
      fresh: false,
    });

    // 2. It matched real data. A floor, never zero: every assertion below is
    //    satisfied by an empty result set, so a window that quietly matched
    //    nothing would pass the whole file.
    expect(result.rows.length).toBeGreaterThanOrEqual(testCase.expect.rows);

    // 3. The rows the wording call was given actually contain the facts the
    //    question asked about — "expected answer substance", checkable without
    //    a live model because the model's input is ours to inspect.
    const answerPrompt = provider.calls[1]!.prompt;
    for (const evidence of testCase.expect.answerEvidence)
      expect(answerPrompt).toContain(evidence);

    // 4. Two calls. Not three: the re-prompt is for failures, and an eval that
    //    quietly cost an extra call would hide a translation that never worked
    //    first time.
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[0]!.prompt).toContain(testCase.question);
    expect(provider.calls[0]!.options.schema).toBeDefined();
    expect(result.answer).toBe("The scripted answer.");
  });
});
