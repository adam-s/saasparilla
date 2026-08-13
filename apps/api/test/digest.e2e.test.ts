// The weekly digest end to end, against real data and a mocked model.
//
// The assertion that matters is not "a row was written" — it is that the
// numbers the digest states are the numbers `/query` states. The digest reads
// through QueryService for exactly that reason, and this suite proves it by
// asking BOTH and comparing, rather than by trusting the wiring.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import type { Pool } from "pg";
import type { Job } from "bullmq";
import { DigestProcessor } from "../src/llm/digest.processor.ts";
import { DigestService } from "../src/llm/digest.service.ts";
import { LlmService } from "../src/llm/llm.service.ts";
import { MockProvider } from "../src/llm/mock.provider.ts";
import { QueryService } from "../src/query/query.service.ts";
import { bootTestApp } from "./support.ts";

let app: INestApplication;
let pool: Pool;
let queries: QueryService;

// The digest summarizes the last COMPLETE week before "now". Seeding into
// 2026-05-04 (a Monday) and asking as-of the following Monday makes the window
// deterministic — no relative-to-today drift.
const WEEK_START = "2026-05-04";
const WEEK_END = "2026-05-10";
const AS_OF = new Date("2026-05-11T08:00:00Z");

/** Content the digest must never carry off the machine. Both are longer than any
 *  project path in the fixture, which is what makes the length bound below a
 *  real check rather than a coincidence. */
const SECRET_TITLE = "SECRET-SESSION-TITLE-refactor-the-billing-code-for-acme-corp";
const SECRET_PATH = "/Users/demo/Projects/busy/src/secret-customer-list.ts";

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function seed(db: Pool): Promise<void> {
  await db.query(
    `insert into projects (id, path, name) values
       ('p-busy', 'Users.demo.Projects.busy', 'busy'),
       ('p-quiet', 'Users.demo.Projects.quiet', 'quiet')`,
  );
  const rows: [number, string, string, number, number, number, string][] = [
    // n, project, startedAt, input, output, cost, shape
    [1, "p-busy", "2026-05-04T10:00:00Z", 1000, 500, 1.5, "explore-heavy"],
    [2, "p-busy", "2026-05-05T10:00:00Z", 2000, 700, 2.5, "explore-heavy"],
    [3, "p-busy", "2026-05-06T10:00:00Z", 1500, 300, 1.0, "one-shot"],
    [4, "p-quiet", "2026-05-07T10:00:00Z", 100, 50, 0.25, "one-shot"],
    // The week BEFORE, so the delta has something to compare against.
    [5, "p-busy", "2026-04-27T10:00:00Z", 500, 100, 0.5, "one-shot"],
    // …and a session in the week AFTER, which must NOT be counted.
    [6, "p-busy", "2026-05-11T10:00:00Z", 9999, 9999, 99.0, "one-shot"],
  ];
  for (const [n, project, startedAt, input, output, cost, shape] of rows)
    await db.query(
      `insert into sessions (id, project_id, title, model, started_at, ended_at, turn_count,
                             input_tokens, output_tokens, cache_read_tokens,
                             cache_creation_tokens, est_cost_usd, shape, shape_evidence)
       values ($1,$2,$3,'claude-opus-5',$4,$4::timestamptz + interval '10 min',2,
               $5,$6,0,0,$7,$8,'["fixture"]'::jsonb)`,
      [uuid(n), project, n === 1 ? SECRET_TITLE : `session ${n}`, startedAt, input, output, cost, shape],
    );

  // Focus time, so the digest's focusSeconds is compared against a NON-ZERO
  // number: [10:00, 10:01] and [10:00:30, 10:01:30] merge to 90s, and the
  // null-duration call floors to 30s ⇒ 120s in the window. Without these the
  // comparison would be 0 === 0 and would prove nothing about the merge path.
  await db.query(
    `insert into tool_calls (id, session_id, turn_idx, name, file_path, started_at, duration_ms, is_error) values
       ('d1', $1, 0, 'Bash', $3, '2026-05-04T10:00:00Z', 60000, false),
       ('d2', $1, 0, 'Read', $3, '2026-05-04T10:00:30Z', 60000, false),
       ('d3', $1, 1, 'Edit', $3, '2026-05-04T10:05:00Z', null,  true),
       ('d4', $2, 0, 'Bash', $3, '2026-05-11T10:00:00Z', 60000, false)`,
    [uuid(1), uuid(6), SECRET_PATH],
  );
}

beforeAll(async () => {
  ({ app, pool } = await bootTestApp({
    database: "saasparilla_digest_e2e",
    redisDb: 8,
    // The scheduler must not register a weekly job in a test Redis, and the
    // provider is pinned so nothing here can reach a real model.
    // TZ pinned like every other M8 suite. The digest resolves its week in the
    // ANALYTICS zone (correctly — a Niue-hosted server really should report a
    // different week), so a fixture anchored to AS_OF only has one right answer
    // once the calendar is fixed. Unpinned, this suite failed 7 tests under
    // Pacific/Niue — found by the gate review, which ran the tz-matrix at the
    // api workspace that the evidence run had skipped.
    env: { DIGEST_ENABLED: "false", LLM_PROVIDER: "none", TZ: "UTC" },
    seed,
  }));
  queries = app.get(QueryService);
}, 120_000);

afterAll(async () => {
  await app.close();
  await pool.end();
});

/** A digest service wired to a scripted model, so the aggregation is exercised
 *  for real while the wording is ours. */
const withModel = (...scripts: ConstructorParameters<typeof MockProvider>) => {
  const provider = new MockProvider(...scripts);
  return {
    provider,
    service: new DigestService(pool, queries, new LlmService(pool, provider)),
  };
};

describe("the digest's numbers", () => {
  it("summarizes the last COMPLETE week, excluding the week in progress", async () => {
    const { service } = withModel();
    const input = await service.gather(AS_OF);
    expect(input.weekStart).toBe(WEEK_START);
    expect(input.weekEnd).toBe(WEEK_END);
    // Session 6 sits on 2026-05-11, inside the current week. Four sessions
    // belong to the window; session 5 is the week before.
    expect(input.totals.sessions).toBe(4);
  });

  it("states the same totals /query states — the point of reading through it", async () => {
    const { service } = withModel();
    const input = await service.gather(AS_OF);

    const response = await request(app.getHttpServer())
      .post("/query")
      .send({
        metrics: ["sessions.count", "tokens.total", "cost.estimated", "focus.time"],
        timeDimension: { start: WEEK_START, end: WEEK_END },
      })
      .expect(200);
    const row = response.body.rows[0];

    // Positive preconditions FIRST: every comparison below is satisfied by
    // 0 === 0, so a window that quietly matched nothing would agree perfectly
    // and assert nothing (the vacuity that cost M7 two review rounds).
    expect(input.totals.tokens).toBe(6150);
    expect(input.totals.costUsd).toBeCloseTo(5.25, 6);
    expect(input.totals.focusSeconds).toBe(120);

    // If these ever diverge, the dashboard and the digest are two truths and
    // neither is trustworthy — the M7 lesson, applied one layer up.
    expect(input.totals.sessions).toBe(row["sessions.count"]);
    expect(input.totals.tokens).toBe(row["tokens.total"]);
    expect(input.totals.costUsd).toBeCloseTo(row["cost.estimated"], 6);
    expect(input.totals.focusSeconds).toBeCloseTo(row["focus.time"], 6);
  });

  it("labels projects by PATH, never by the colliding leaf name", async () => {
    const { service } = withModel();
    const input = await service.gather(AS_OF);
    // `groupBy: project` would label these "busy" and "quiet" — and 27 real
    // projects on this machine are all named "1" (DECISIONS M3).
    expect(input.projects[0]!.project).toBe("Users.demo.Projects.busy");
    expect(input.projects.map((p) => p.project)).toContain("Users.demo.Projects.quiet");
  });

  it("orders projects busiest-first and carries each one's prior week", async () => {
    const { service } = withModel();
    const input = await service.gather(AS_OF);
    const busy = input.projects[0]!;
    expect(busy.sessions).toBe(3);
    expect(busy.tokens).toBe(1000 + 500 + 2000 + 700 + 1500 + 300);
    // Session 5 is p-busy's only session in the preceding week.
    expect(busy.previous).toMatchObject({ sessions: 1, tokens: 600 });
    // …and the quiet project has no prior week at all, which must be null
    // rather than a zero that reads as "dropped to nothing".
    const quiet = input.projects.find((p) => p.project.endsWith("quiet"))!;
    expect(quiet.previous).toBeNull();
  });

  it("carries the shape mix per project", async () => {
    const { service } = withModel();
    const input = await service.gather(AS_OF);
    expect(input.projects[0]!.shapes).toEqual({ "explore-heavy": 2, "one-shot": 1 });
  });
});

describe("generating and storing", () => {
  it("writes the digest, the model, the prompt version and the input it used", async () => {
    await pool.query("delete from digests");
    const { service, provider } = withModel({ text: "- one\n- two", model: "m", outputTokens: 20 });
    const result = await service.generate(AS_OF);

    expect(result.weekStart).toBe(WEEK_START);
    const { rows } = await pool.query("select * from digests");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ body_md: "- one\n- two", model: "m", prompt_version: "digest@4" });
    // input_summary lets a digest be explained later without re-running the
    // query it summarized — the prompt itself is never stored.
    expect(rows[0].input_summary.totals.sessions).toBe(4);

    // The prompt carried the real numbers, not placeholders.
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]!.prompt).toContain("Users.demo.Projects.busy");
  });

  it("REPLACES a week instead of accumulating variants", async () => {
    await pool.query("delete from digests");
    const first = withModel({ text: "- first" });
    await first.service.generate(AS_OF);
    const second = withModel({ text: "- second" });
    await second.service.generate(AS_OF);

    const { rows } = await pool.query("select body_md from digests");
    // Recompute-and-replace, exactly like a mart partition: otherwise "the
    // latest digest" is ambiguous for the one week anyone would regenerate.
    expect(rows).toHaveLength(1);
    expect(rows[0].body_md).toBe("- second");
  });

  it("refuses to store an empty digest", async () => {
    await pool.query("delete from digests");
    const { service } = withModel({ text: "   " });
    await expect(service.generate(AS_OF)).rejects.toThrow(/empty digest/);
    expect((await pool.query("select 1 from digests")).rowCount).toBe(0);
  });

  it("SKIPS the scheduled job when no provider is available, rather than failing it", async () => {
    const { service } = withModel();
    // A server with no provider is a supported state. A job that threw here
    // would fill the failed set the obs-admin budgets board watches with
    // something nobody can act on — and `queues.failed.max` is 0.
    const processor = new DigestProcessor(service, new LlmService(pool, undefined));
    const result = await processor.process({ id: "1" } as Job);
    expect(result).toEqual({ skipped: "no provider" });
  });

  it("serves the stored digest over /digest/latest", async () => {
    await pool.query("delete from digests");
    const { service } = withModel({ text: "- bullet", model: "m" });
    await service.generate(AS_OF);

    const response = await request(app.getHttpServer()).get("/digest/latest").expect(200);
    expect(response.body.digest).toMatchObject({ weekStart: WEEK_START, bodyMd: "- bullet" });
  });
});

describe("the egress audit — what leaves the machine", () => {
  it("stores an input_summary whose every string is an id the database already holds", async () => {
    // 06-verification.md §LLM names this test by name. The digest is the one
    // feature that ships a summary of private work to a model, and
    // `input_summary` is the record of exactly what was sent. Session titles are
    // user prose and tool_call file_paths are filesystem paths; both are in the
    // fixture, and both are longer than any project path in it — which is what
    // makes the length bound below a check rather than a coincidence.
    await pool.query("delete from digests");
    const { service } = withModel({ text: "- a bullet", model: "m" });
    await service.generate(AS_OF);

    const { rows } = await pool.query<{ input_summary: unknown }>(
      "select input_summary from digests",
    );
    const summary = rows[0]!.input_summary;
    const serialized = JSON.stringify(summary);

    // Positive precondition: the fixture really does contain both secrets, so
    // "absent from the summary" means something.
    const seeded = await pool.query<{ n: number }>(
      "select (select count(*) from sessions where title = $1) + (select count(*) from tool_calls where file_path = $2) as n",
      [SECRET_TITLE, SECRET_PATH],
    );
    expect(Number(seeded.rows[0]!.n)).toBeGreaterThan(0);

    expect(serialized).not.toContain(SECRET_TITLE);
    expect(serialized).not.toContain(SECRET_PATH);

    // 06-verification.md §LLM: the summary "contains no string longer than a
    // project name". Applied literally that is unsatisfiable and always was —
    // the fixture's names are `busy` and `quiet` (5 chars), while the structure
    // legitimately carries project PATHS, ISO dates, shape ids and a timezone,
    // all longer. The bound was silently relaxed to "longest project path",
    // which is a paraphrase of the spec, and this repo's rule is that quoted
    // spec copy is asserted verbatim or the divergence is logged. Logged:
    // DECISIONS.md, M8.
    //
    // What replaces it is stronger than either version, not weaker. The spec's
    // INTENT is that no prose escapes — no session title, no file path, no
    // prompt body. So every string is checked against an allow-list built FROM
    // THE DATABASE: a project path, a project name, a shape id, an ISO date, or
    // the analytics zone. A new field carrying anything else fails here, no
    // matter how short it is — which a length bound would have waved through.
    // Values and keys are collected separately because they are different
    // kinds of thing. A VALUE is data — it came from the database and must be
    // an id the database still holds. A KEY is structure — a field name chosen
    // by DigestInput — except in `shapes`, which is a keyed record whose keys
    // ARE data. So keys are checked against the field names plus the same
    // allow-list, which lets shape ids through and makes a NEW field fail until
    // somebody looks at it.
    const strings: string[] = [];
    const keys: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === "string") strings.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === "object")
        for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
          keys.push(key);
          walk(nested);
        }
    };
    walk(summary);

    /** DigestInput's field names, pinned. Not a convenience list — it is the
     *  point: a field added to the summary fails here until someone decides
     *  whether it may leave the machine. */
    const FIELDS = new Set([
      "weekStart",
      "weekEnd",
      "timezone",
      "totals",
      "projects",
      "sessions",
      "tokens",
      "costUsd",
      "focusSeconds",
      "project",
      "shapes",
      "previous",
    ]);

    const { rows: projects } = await pool.query<{ path: string; name: string }>(
      "select path, name from projects",
    );
    const { rows: shapes } = await pool.query<{ shape: string }>(
      "select distinct shape from sessions where shape is not null",
    );
    const allowed = new Set([
      ...projects.map((row) => row.path),
      ...projects.map((row) => row.name),
      ...shapes.map((row) => row.shape),
      "UTC",
    ]);
    // Positive precondition: an empty allow-list plus an empty string list is
    // how this passes while measuring nothing.
    expect(projects.length).toBeGreaterThan(0);
    expect(strings.length).toBeGreaterThan(0);

    expect(keys.length).toBeGreaterThan(0);
    const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);
    const unexpected = strings.filter((value) => !allowed.has(value) && !isDate(value));
    expect(unexpected).toEqual([]);
    const unexpectedKeys = keys.filter((key) => !FIELDS.has(key) && !allowed.has(key));
    expect(unexpectedKeys).toEqual([]);

    // And the length bound as well, at the tightest value the data permits —
    // both checks, since one catches long prose and the other catches a short
    // leak like a branch name or a model id.
    const longestProjectPath = Math.max(...projects.map((row) => row.path.length));
    const worst = strings.reduce((a, b) => (a.length >= b.length ? a : b), "");
    expect(worst.length).toBeLessThanOrEqual(longestProjectPath);
  });
});
