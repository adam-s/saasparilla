// e2e for the query plane (06-verification.md §API): the REAL Nest app over
// supertest against a dockerized Postgres, on a hand-built fixture whose every
// expected number is derivable by hand from the rows inserted below.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { Pool } from "pg";
import { RateLimitStore } from "../src/common/rate-limit.guard.ts";
import { PoolStats } from "../src/db.ts";
import { bootTestApp } from "./support.ts";

let app: INestApplication;
let pool: Pool;

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface SessionFixture {
  n: number;
  project: string;
  startedAt: string;
  endedAt: string;
  turns: number;
  input: number;
  output: number;
  cacheRead: number;
  cost: number | null;
  model: string | null;
  shape: string;
}

// Weeks are Monday-anchored: 2026-05-04 is a Monday, so s1/s2/s4 land in the
// 2026-05-04 bucket and s3 (May 12) in 2026-05-11.
const SESSIONS: SessionFixture[] = [
  { n: 1, project: "p-alpha", startedAt: "2026-05-04T10:00:00Z", endedAt: "2026-05-04T10:10:00Z", turns: 2, input: 1000, output: 500, cacheRead: 3000, cost: 1.5, model: "claude-opus-5", shape: "delegation" },
  { n: 2, project: "p-alpha", startedAt: "2026-05-05T10:00:00Z", endedAt: "2026-05-05T10:20:00Z", turns: 4, input: 2000, output: 1000, cacheRead: 0, cost: 2.5, model: "claude-sonnet-5", shape: "thrash" },
  { n: 3, project: "p-alpha", startedAt: "2026-05-12T10:00:00Z", endedAt: "2026-05-12T10:05:00Z", turns: 6, input: 500, output: 100, cacheRead: 500, cost: null, model: null, shape: "other" },
  { n: 4, project: "p-beta", startedAt: "2026-05-06T09:00:00Z", endedAt: "2026-05-06T09:30:00Z", turns: 3, input: 100, output: 50, cacheRead: 100, cost: 0.5, model: "claude-opus-5", shape: "one-shot" },
  { n: 5, project: "p-gamma", startedAt: "2026-06-01T00:30:00Z", endedAt: "2026-06-01T01:00:00Z", turns: 1, input: 7, output: 7, cacheRead: 7, cost: 0.07, model: "claude-opus-5", shape: "one-shot" },
  // July pair: same range, sibling projects whose paths share a prefix —
  // the DESCENDANT_OF segment-boundary case, with no test-local inserts to
  // leak into the May-scoped expectations above if an assertion fails.
  { n: 6, project: "p-alpha", startedAt: "2026-07-01T08:00:00Z", endedAt: "2026-07-01T08:10:00Z", turns: 1, input: 10, output: 10, cacheRead: 0, cost: 0.1, model: "claude-opus-5", shape: "one-shot" },
  { n: 7, project: "p-alpha2", startedAt: "2026-07-01T09:00:00Z", endedAt: "2026-07-01T09:05:00Z", turns: 1, input: 9, output: 9, cacheRead: 0, cost: 0.09, model: "claude-opus-5", shape: "one-shot" },
  // p-nested sits UNDER p-alpha, which makes alpha an interior node with
  // sessions of its own — the case where the two rollup modes disagree.
  { n: 8, project: "p-nested", startedAt: "2026-08-03T12:00:00Z", endedAt: "2026-08-03T12:20:00Z", turns: 2, input: 20, output: 20, cacheRead: 0, cost: 0.2, model: "claude-sonnet-5", shape: "explore-heavy" },
];

async function seed(pool: Pool): Promise<void> {
  await pool.query(
    `insert into projects (id, path, name) values
       ('p-alpha',  'Users.demo.Projects.alpha',  'alpha'),
       ('p-alpha2', 'Users.demo.Projects.alpha2', 'alpha2'),
       ('p-beta',   'Users.demo.Projects.beta',   'beta'),
       ('p-nested', 'Users.demo.Projects.alpha.sub', 'sub'),
       ('p-gamma',  'Users.demo.Other.gamma',     'gamma')`,
  );
  for (const s of SESSIONS) {
    await pool.query(
      `insert into sessions (id, project_id, title, model, git_branch, started_at, ended_at,
                             turn_count, input_tokens, output_tokens, cache_read_tokens,
                             cache_creation_tokens, est_cost_usd, shape, shape_evidence)
       values ($1,$2,$3,$4,'main',$5,$6,$7,$8,$9,$10,0,$11,$12,$13::jsonb)`,
      [
        uuid(s.n), s.project, `session ${s.n}`, s.model, s.startedAt, s.endedAt, s.turns,
        s.input, s.output, s.cacheRead, s.cost, s.shape,
        JSON.stringify([`${s.shape}: fixture`]),
      ],
    );
  }
  // Focus time on 2026-05-04: [10:00, 10:01] and [10:00:30, 10:01:30] merge to
  // 90s; the null-duration call floors to 30s ⇒ 120s. 2026-05-05 adds 30s
  // (a 10s call also floors to 30s) ⇒ 150s for the week.
  await pool.query(
    `insert into tool_calls (id, session_id, turn_idx, name, started_at, duration_ms, is_error) values
       ('tc1', $1, 0, 'Bash', '2026-05-04T10:00:00Z', 60000, false),
       ('tc2', $1, 0, 'Read', '2026-05-04T10:00:30Z', 60000, false),
       ('tc3', $1, 1, 'Edit', '2026-05-04T10:05:00Z', null,  true),
       ('tc4', $2, 0, 'Bash', '2026-05-05T10:00:00Z', 10000, false),
       ('tc5', $3, 0, 'Read', '2026-05-06T09:00:00Z', 45000, false)`,
    [uuid(1), uuid(2), uuid(4)],
  );
  await pool.query(
    `insert into turns (session_id, idx, prompt_chars, started_at, ended_at, input_tokens, output_tokens) values
       ($1, 0, 120, '2026-05-04T10:00:00Z', '2026-05-04T10:03:00Z', 600, 300),
       ($1, 1,  80, '2026-05-04T10:04:00Z', '2026-05-04T10:10:00Z', 400, 200)`,
    [uuid(1)],
  );
  await pool.query("update ingest_watermark set version = 41 where id = 1");
}

beforeAll(async () => {
  process.env["TZ"] = "UTC"; // bucket boundaries must not depend on the host
  const booted = await bootTestApp({
    database: "saasparilla_query_test",
    redisDb: 15,
    env: {
      // the suite makes far more than 100 requests; the 429 test tightens the
      // live limit back to 100 for its own storm
      RATE_LIMIT_PER_MIN: "100000",
      // the watermark is re-read after this; a slow box must not turn the
      // "a cache hit issues no Postgres query" assertion into a flake
      WATERMARK_TTL_MS: "60000",
      // PINNED, not left to detection: this suite asserts the no-provider
      // behaviour, and auto-detection makes that answer depend on whether the
      // machine running the tests happens to have `claude` on PATH.
      LLM_PROVIDER: "none",
    },
    seed,
  });
  app = booted.app;
  pool = booted.pool;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const http = (): request.Agent => request(app.getHttpServer());
const MAY = { start: "2026-05-01", end: "2026-05-31" };
// the whole fixture window — list endpoints are scoped to it so nothing else
// written to the database can change what a page contains
const RANGE = "start=2026-05-01&end=2026-08-31";

interface QueryBody {
  metrics: string[];
  groupBy?: string | null;
  filters?: unknown[];
  timeDimension: { granularity: string | null; start: string; end: string };
  limit?: number;
  cursor?: string | null;
  fresh?: boolean;
}

const query = (body: QueryBody): request.Test => http().post("/query").send(body);

describe("POST /query — the 03-api.md example", () => {
  it("groups by project over week buckets under a DESCENDANT_OF filter", async () => {
    const res = await query({
      metrics: ["tokens.total", "sessions.count"],
      groupBy: "project",
      filters: [{ field: "project.path", op: "DESCENDANT_OF", value: "Users.demo.Projects" }],
      timeDimension: { granularity: "week", ...MAY },
    });
    expect(res.status).toBe(200);
    expect(res.body.rows).toEqual([
      { group: "alpha", ts: "2026-05-04", "tokens.total": 4500, "sessions.count": 2 },
      { group: "alpha", ts: "2026-05-11", "tokens.total": 600, "sessions.count": 1 },
      { group: "beta", ts: "2026-05-04", "tokens.total": 150, "sessions.count": 1 },
    ]);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.annotations["tokens.total"]).toEqual({ unit: "tokens", name: "Total tokens" });
    expect(res.body.annotations["sessions.count"]).toEqual({ unit: "count", name: "Sessions" });
    expect(res.body.annotations.timezone).toBe("UTC");
    expect(res.body.annotations.watermarkVersion).toBe(41);
  });

  it("DESCENDANT_OF stops at the segment boundary (alpha2 is not under alpha)", async () => {
    const july = { granularity: null, start: "2026-07-01", end: "2026-07-31" };
    const both = await query({
      metrics: ["sessions.count"],
      groupBy: "project",
      filters: [{ field: "project.path", op: "DESCENDANT_OF", value: "Users.demo.Projects" }],
      timeDimension: july,
    });
    expect(both.body.rows).toEqual([
      { group: "alpha", "sessions.count": 1 },
      { group: "alpha2", "sessions.count": 1 },
    ]);

    const res = await query({
      metrics: ["sessions.count"],
      groupBy: "project",
      filters: [{ field: "project.path", op: "DESCENDANT_OF", value: "Users.demo.Projects.alpha" }],
      timeDimension: july,
    });
    expect(res.body.rows).toEqual([{ group: "alpha", "sessions.count": 1 }]);
  });

  it("omits group and ts when neither dimension is requested", async () => {
    const res = await query({
      metrics: ["sessions.count", "tokens.output"],
      timeDimension: { granularity: null, ...MAY },
    });
    expect(res.body.rows).toEqual([{ "sessions.count": 4, "tokens.output": 1650 }]);
  });

  it("labels a null group value '(unknown)'", async () => {
    const res = await query({
      metrics: ["sessions.count"],
      groupBy: "model",
      timeDimension: { granularity: null, start: "2026-05-12", end: "2026-05-12" },
    });
    expect(res.body.rows).toEqual([{ group: "(unknown)", "sessions.count": 1 }]);
  });
});

describe("POST /query — metric semantics", () => {
  it("cost is null (never 0) when every session in the bucket has an unknown model", async () => {
    const res = await query({
      metrics: ["cost.estimated"],
      groupBy: "project",
      filters: [{ field: "project.id", op: "EQ", value: "p-alpha" }],
      timeDimension: { granularity: "week", ...MAY },
    });
    expect(res.body.rows).toEqual([
      { group: "alpha", ts: "2026-05-04", "cost.estimated": 4 },
      { group: "alpha", ts: "2026-05-11", "cost.estimated": null },
    ]);
  });

  it("cache.hit_ratio divides cache reads by cache reads + fresh input", async () => {
    const res = await query({
      metrics: ["cache.hit_ratio"],
      filters: [{ field: "project.id", op: "EQ", value: "p-alpha" }],
      timeDimension: { granularity: null, start: "2026-05-04", end: "2026-05-04" },
    });
    expect(res.body.rows[0]["cache.hit_ratio"]).toBeCloseTo(3000 / 4000, 10);
  });

  it("tools.error_rate is a real 0 when calls succeeded, and calls are per bucket", async () => {
    const res = await query({
      metrics: ["tools.calls", "tools.error_rate"],
      groupBy: "project",
      timeDimension: { granularity: "day", ...MAY },
    });
    expect(res.body.rows).toEqual([
      { group: "alpha", ts: "2026-05-04", "tools.calls": 3, "tools.error_rate": 1 / 3 },
      { group: "alpha", ts: "2026-05-05", "tools.calls": 1, "tools.error_rate": 0 },
      { group: "beta", ts: "2026-05-06", "tools.calls": 1, "tools.error_rate": 0 },
    ]);
  });

  it("focus.time merges overlapping calls and floors each at 30s", async () => {
    const res = await query({
      metrics: ["focus.time"],
      groupBy: "project",
      filters: [{ field: "project.id", op: "EQ", value: "p-alpha" }],
      timeDimension: { granularity: "week", ...MAY },
    });
    // 2026-05-04: [10:00,10:01] ∪ [10:00:30,10:01:30] = 90s, + 30s floor = 120s
    // 2026-05-05: a 10s call floors to 30s ⇒ week total 150s
    expect(res.body.rows).toEqual([{ group: "alpha", ts: "2026-05-04", "focus.time": 150 }]);
  });

  it("buckets by hour for the focus heatmap, labelled YYYY-MM-DDTHH:00 local", async () => {
    const res = await query({
      metrics: ["tools.calls", "focus.time"],
      groupBy: "project",
      filters: [{ field: "project.id", op: "EQ", value: "p-alpha" }],
      timeDimension: { granularity: "hour", start: "2026-05-04", end: "2026-05-04" },
    });
    // The label is local time, so derive it from the fixture instant rather
    // than hardcoding an offset the CI box may not share.
    const tz = process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hour12: false,
    }).formatToParts(new Date("2026-05-04T10:00:00Z"));
    const part = (type: string) => parts.find((p) => p.type === type)!.value;
    const expected = `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:00`;

    expect(res.body.rows).toEqual([
      { group: "alpha", ts: expected, "tools.calls": 3, "focus.time": 120 },
    ]);
  });

  it("never reports more than an hour of focus in an hour bucket", async () => {
    const res = await query({
      metrics: ["focus.time"],
      groupBy: "project",
      timeDimension: { granularity: "hour", start: "2026-05-01", end: "2026-05-31" },
      limit: 500,
    });
    const overflowing = res.body.rows.filter((row) => Number(row["focus.time"]) > 3600);
    expect(overflowing, JSON.stringify(overflowing)).toEqual([]);
  });

  it("percentiles match a sort-based oracle over the same rows", async () => {
    const res = await query({
      metrics: ["session.duration.p50", "session.duration.p90", "turns.per_session.p50"],
      timeDimension: { granularity: null, ...MAY },
    });
    const durations = SESSIONS.filter((s) => s.startedAt < "2026-06")
      .map((s) => (Date.parse(s.endedAt) - Date.parse(s.startedAt)) / 1000)
      .sort((a, b) => a - b);
    const oracle = (xs: number[], p: number): number => {
      const rank = (p / 100) * (xs.length - 1);
      const lo = Math.floor(rank);
      const hi = Math.ceil(rank);
      return xs[lo]! + (rank - lo) * (xs[hi]! - xs[lo]!);
    };
    expect(res.body.rows[0]["session.duration.p50"]).toBeCloseTo(oracle(durations, 50), 6);
    expect(res.body.rows[0]["session.duration.p90"]).toBeCloseTo(oracle(durations, 90), 6);
    expect(res.body.rows[0]["turns.per_session.p50"]).toBeCloseTo(
      oracle([2, 3, 4, 6], 50),
      6,
    );
  });

  it("mixes session and tool metrics, leaving buckets with no data null", async () => {
    const res = await query({
      metrics: ["sessions.count", "tools.calls"],
      groupBy: "project",
      timeDimension: { granularity: "day", start: "2026-05-11", end: "2026-05-13" },
    });
    // s3 exists on 05-12 with no tool calls at all
    expect(res.body.rows).toEqual([
      { group: "alpha", ts: "2026-05-12", "sessions.count": 1, "tools.calls": null },
    ]);
  });

  it("groups tool metrics by tool name", async () => {
    const res = await query({
      metrics: ["tools.calls"],
      groupBy: "tool",
      filters: [{ field: "tool.name", op: "IN", value: ["Bash", "Read"] }],
      timeDimension: { granularity: null, ...MAY },
    });
    expect(res.body.rows).toEqual([
      { group: "Bash", "tools.calls": 2 },
      { group: "Read", "tools.calls": 2 },
    ]);
  });

  it("honours the inclusive end date in the server timezone", async () => {
    const inside = await query({
      metrics: ["sessions.count"],
      timeDimension: { granularity: null, start: "2026-06-01", end: "2026-06-01" },
    });
    expect(inside.body.rows).toEqual([{ "sessions.count": 1 }]);
    const before = await query({
      metrics: ["sessions.count"],
      timeDimension: { granularity: null, start: "2026-05-31", end: "2026-05-31" },
    });
    expect(before.body.rows).toEqual([]);
  });
});

describe("POST /query — cursor pagination", () => {
  it("walks more than two pages and stays stable while rows are inserted", async () => {
    const page = async (cursor: string | null): Promise<{ body: QueryBody; res: request.Response }> => {
      const body: QueryBody = {
        metrics: ["sessions.count"],
        groupBy: "project",
        timeDimension: { granularity: "day", start: "2026-05-01", end: "2026-06-30" },
        limit: 1,
        cursor,
      };
      return { body, res: await query(body) };
    };

    const seen: Array<{ group: string; ts: string }> = [];
    let cursor: string | null = null;
    try {
      for (let i = 0; i < 10; i++) {
        const { res } = await page(cursor);
        expect(res.status).toBe(200);
        for (const row of res.body.rows) seen.push({ group: row.group, ts: row.ts });
        cursor = res.body.nextCursor;
        if (cursor === null) break;
        // an insert BEHIND the cursor must not shift the remaining pages
        if (i === 0)
          await pool.query(
            `insert into sessions (id, project_id, started_at, ended_at, turn_count, input_tokens, output_tokens, cache_read_tokens)
             values ($1,'p-alpha','2026-05-04T23:00:00Z','2026-05-04T23:01:00Z',1,1,1,0)`,
            [uuid(91)],
          );
      }
    } finally {
      // cleanup runs even when an expectation above throws, so a failure here
      // cannot poison every other test's numbers
      await pool.query("delete from sessions where id = $1", [uuid(91)]);
    }
    expect(seen).toEqual([
      { group: "alpha", ts: "2026-05-04" },
      { group: "alpha", ts: "2026-05-05" },
      { group: "alpha", ts: "2026-05-12" },
      { group: "beta", ts: "2026-05-06" },
      { group: "gamma", ts: "2026-06-01" },
    ]);
    expect(cursor).toBeNull();
  });

  it("400 INVALID_CURSOR on a tampered cursor", async () => {
    const res = await query({
      metrics: ["sessions.count"],
      timeDimension: { granularity: null, ...MAY },
      cursor: "not-a-cursor!!",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_CURSOR");
  });
});

describe("POST /query — cache", () => {
  const SEP = { granularity: null, start: "2026-09-01", end: "2026-09-30" };
  const body = { metrics: ["sessions.count"], timeDimension: SEP };

  it("serves a repeat query without touching Postgres, and fresh:true refreshes it", async () => {
    const stats = app.get(PoolStats);
    const first = await query(body);
    expect(first.body.rows).toEqual([]);

    const before = stats.queries;
    const second = await query(body);
    expect(second.body.rows).toEqual([]);
    expect(stats.queries).toBe(before); // the whole point of the cache
    try {
      await pool.query(
        `insert into sessions (id, project_id, started_at, ended_at, turn_count, input_tokens, output_tokens, cache_read_tokens)
         values ($1,'p-beta','2026-09-15T10:00:00Z','2026-09-15T10:01:00Z',1,5,5,0)`,
        [uuid(92)],
      );
      // still the cached answer: staleness is bounded by the TTL, not by
      // invalidation code (the watermark version is what moves it)
      const stale = await query(body);
      expect(stale.body.rows).toEqual([]);

      const fresh = await query({ ...body, fresh: true });
      expect(fresh.body.rows).toEqual([{ "sessions.count": 1 }]);
      expect(stats.queries).toBeGreaterThan(before);

      // fresh bypasses the read but still POPULATES, so the next reader is hot
      const afterFresh = stats.queries;
      const warm = await query(body);
      expect(warm.body.rows).toEqual([{ "sessions.count": 1 }]);
      expect(stats.queries).toBe(afterFresh);
    } finally {
      await pool.query("delete from sessions where id = $1", [uuid(92)]);
    }
  });

  it("keys on the request, so a different query is a different entry", async () => {
    const other = await query({ ...body, metrics: ["tokens.total"] });
    expect(other.body.rows).toEqual([]);
    expect(other.body.annotations["tokens.total"]).toBeDefined();
  });
});

describe("rate limiting", () => {
  it("429s the 101st request in a minute and says when to retry", async () => {
    const store = app.get(RateLimitStore);
    const relaxed = store.limit;
    store.limit = 100; // a fresh window: the counter is keyed by limit too
    try {
      for (let i = 0; i < 100; i++) {
        const res = await http().get("/metadata/metrics");
        expect(res.status).toBe(200);
      }
      const blocked = await http().get("/metadata/metrics");
      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("RATE_LIMITED");
      expect(blocked.headers["retry-after"]).toBe("60");
    } finally {
      store.limit = relaxed;
    }
  });

  it("never rate-limits /hooks — a rejected hook is a lost event", async () => {
    const store = app.get(RateLimitStore);
    const relaxed = store.limit;
    store.limit = 1;
    try {
      for (let i = 0; i < 5; i++) {
        const res = await http().post("/hooks").send({ hook_event_name: "Stop", session_id: "s" });
        expect(res.status).toBe(200);
      }
      expect((await http().get("/healthz")).status).toBeLessThan(500);
      expect((await http().get("/perf/budgets")).status).toBe(200);
    } finally {
      store.limit = relaxed;
    }
  });
});

describe("POST /query — every 400 path", () => {
  const base = { metrics: ["sessions.count"], timeDimension: { granularity: null, ...MAY } };

  const cases: Array<[string, string, object]> = [
    ["UNKNOWN_FIELD", "an unknown top-level field", { ...base, extra: 1 }],
    ["UNKNOWN_FIELD", "an unknown timeDimension field", { ...base, timeDimension: { granularity: null, ...MAY, tz: "UTC" } }],
    ["INVALID_METRIC", "an unknown metric id", { ...base, metrics: ["tokens.totl"] }],
    ["INVALID_METRIC", "a groupBy the metric does not support", { ...base, metrics: ["tokens.total"], groupBy: "shape" }],
    ["INVALID_FILTER", "an unknown filter field", { ...base, filters: [{ field: "session.mdl", op: "EQ", value: "x" }] }],
    ["INVALID_FILTER", "DESCENDANT_OF on a field that is not a path", { ...base, filters: [{ field: "session.model", op: "DESCENDANT_OF", value: "x" }] }],
    ["INVALID_FILTER", "GTE on a field that is not a date", { ...base, filters: [{ field: "session.shape", op: "GTE", value: "x" }] }],
    ["INVALID_FILTER", "a tool filter over a session metric", { ...base, filters: [{ field: "tool.name", op: "EQ", value: "Bash" }] }],
    ["INVALID_FILTER", "IN without an array", { ...base, filters: [{ field: "session.model", op: "IN", value: "x" }] }],
    ["VALIDATION", "no metrics", { ...base, metrics: [] }],
    ["VALIDATION", "more than six metrics", { ...base, metrics: ["sessions.count", "tokens.total", "tokens.output", "tokens.cache_read", "cost.estimated", "focus.time", "tools.calls"] }],
    ["VALIDATION", "a duplicated metric", { ...base, metrics: ["sessions.count", "sessions.count"] }],
    ["VALIDATION", "a missing timeDimension", { metrics: ["sessions.count"] }],
    ["VALIDATION", "a non-date start", { ...base, timeDimension: { granularity: null, start: "May 1", end: "2026-05-31" } }],
    ["VALIDATION", "end before start", { ...base, timeDimension: { granularity: null, start: "2026-05-31", end: "2026-05-01" } }],
    ["VALIDATION", "an unknown granularity", { ...base, timeDimension: { granularity: "fortnight", ...MAY } }],
    ["VALIDATION", "an unknown groupBy", { ...base, groupBy: "branch" }],
    ["VALIDATION", "a limit above 500", { ...base, limit: 501 }],
    ["VALIDATION", "a non-boolean fresh", { ...base, fresh: "yes" }],
    ["VALIDATION", "nine filters", { ...base, filters: Array.from({ length: 9 }, () => ({ field: "session.shape", op: "EQ", value: "other" })) }],
  ];

  for (const [code, what, body] of cases) {
    it(`400 ${code} on ${what}`, async () => {
      const res = await http().post("/query").send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(code);
      expect(res.body.error.message.length).toBeGreaterThan(10);
    });
  }

  it("names the valid metric ids when the id is wrong", async () => {
    const res = await http().post("/query").send({ ...base, metrics: ["tokens.totl"] });
    expect(res.body.error.message).toContain("tokens.total");
    expect(res.body.error.details.field).toBe("metrics[0]");
  });
});

describe("GET /metadata/projects", () => {
  const ALL = "start=2026-05-01&end=2026-08-31";

  interface Node {
    id: string;
    name: string;
    path: string;
    sessions: number;
    children: Node[];
  }
  const find = (nodes: Node[], path: string): Node | undefined => {
    for (const node of nodes) {
      if (node.path === path) return node;
      const hit = find(node.children, path);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };

  it("rolls counts up the tree in hierarchical mode", async () => {
    const res = await http().get(`/metadata/projects?${ALL}`);
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe("hierarchical");
    const tree: Node[] = res.body.tree;
    expect(tree.map((n) => n.path)).toEqual(["Users"]);
    expect(find(tree, "Users")!.sessions).toBe(8);
    expect(find(tree, "Users.demo.Projects")!.sessions).toBe(7);
    expect(find(tree, "Users.demo.Projects.alpha")!.sessions).toBe(5); // 4 own + 1 in sub
    expect(find(tree, "Users.demo.Other.gamma")!.sessions).toBe(1);
  });

  it("leaf-only drops an interior node's own sessions — the Span gotcha", async () => {
    const res = await http().get(`/metadata/projects?mode=leaf-only&${ALL}`);
    expect(res.body.mode).toBe("leaf-only");
    const tree: Node[] = res.body.tree;
    expect(find(tree, "Users.demo.Projects.alpha")!.sessions).toBe(1); // alpha's own 4 vanish
    expect(find(tree, "Users.demo.Projects")!.sessions).toBe(3);
    expect(find(tree, "Users")!.sessions).toBe(4);
  });

  it("carries the real project id on ingested nodes and a munged one on directories", async () => {
    const tree: Node[] = (await http().get(`/metadata/projects?${ALL}`)).body.tree;
    expect(find(tree, "Users.demo.Projects.alpha")!.id).toBe("p-alpha");
    expect(find(tree, "Users.demo.Projects")!.id).toBe("-Users-demo-Projects");
    expect(find(tree, "Users.demo.Projects")!.children.map((c) => c.name)).toEqual([
      "alpha",
      "alpha2",
      "beta",
    ]);
  });

  it("defaults to the last 30 days", async () => {
    // compared against the equivalent explicit range rather than against
    // hardcoded counts: the fixture's distance from "today" must not decide
    // whether this passes
    const end = new Date().toISOString().slice(0, 10); // the suite pins TZ=UTC
    const startDate = new Date(`${end}T00:00:00Z`);
    startDate.setUTCDate(startDate.getUTCDate() - 29);
    const start = startDate.toISOString().slice(0, 10);

    const implicit = await http().get("/metadata/projects");
    const explicit = await http().get(`/metadata/projects?start=${start}&end=${end}`);
    expect(implicit.status).toBe(200);
    expect(implicit.body).toEqual(explicit.body);
  });

  it("400s an unknown mode and an unknown parameter", async () => {
    const mode = await http().get("/metadata/projects?mode=flat");
    expect(mode.status).toBe(400);
    expect(mode.body.error.code).toBe("VALIDATION");
    const param = await http().get("/metadata/projects?depth=2");
    expect(param.status).toBe(400);
    expect(param.body.error.code).toBe("UNKNOWN_FIELD");
  });
});

describe("GET /sessions", () => {
  it("returns the documented row shape", async () => {
    const res = await http().get(`/sessions?${RANGE}&q=session 1`);
    expect(res.status).toBe(200);
    expect(res.body.sessions).toEqual([
      {
        id: uuid(1),
        title: "session 1",
        project: { id: "p-alpha", name: "alpha" },
        startedAt: "2026-05-04T10:00:00Z",
        endedAt: "2026-05-04T10:10:00Z",
        durationSec: 600,
        turnCount: 2,
        model: "claude-opus-5",
        gitBranch: "main",
        tokens: { input: 1000, output: 500, cacheRead: 3000, cacheCreation: 0 },
        estCostUsd: 1.5,
        shape: "delegation",
        active: false,
      },
    ]);
    expect(res.body.nextCursor).toBeNull();
  });

  it("defaults to newest first", async () => {
    const res = await http().get(`/sessions?${RANGE}`);
    expect(res.body.sessions.map((s: { title: string }) => s.title)).toEqual([
      "session 8", "session 7", "session 6", "session 5",
      "session 3", "session 4", "session 2", "session 1",
    ]);
  });

  it("sorts by tokens and by cost, with unknown cost sorting as 0", async () => {
    const tokens = await http().get(`/sessions?${RANGE}&sort=-tokens`);
    expect(tokens.body.sessions.map((s: { title: string }) => s.title)).toEqual([
      "session 2", "session 1", "session 3", "session 4",
      "session 8", "session 6", "session 7", "session 5",
    ]);
    const cost = await http().get(`/sessions?${RANGE}&sort=cost`);
    expect(cost.body.sessions[0].title).toBe("session 3"); // est_cost_usd is null
    expect(cost.body.sessions[0].estCostUsd).toBeNull();
    expect(cost.body.sessions.at(-1).title).toBe("session 2");
  });

  it("walks pages by cursor without repeating or skipping a row", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const url: string = `/sessions?${RANGE}&limit=3${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`;
      const res = await http().get(url);
      expect(res.status).toBe(200);
      for (const s of res.body.sessions) seen.push(s.title);
      cursor = res.body.nextCursor;
      if (cursor === null) break;
    }
    expect(seen).toEqual([
      "session 8", "session 7", "session 6", "session 5",
      "session 3", "session 4", "session 2", "session 1",
    ]);
    expect(new Set(seen).size).toBe(8);
  });

  it("filters by project path (descendants included), shape, model and range", async () => {
    const under = await http().get(`/sessions?${RANGE}&projectPath=Users.demo.Projects.alpha`);
    expect(under.body.sessions).toHaveLength(5); // alpha's 4 + the nested project's 1
    const shape = await http().get(`/sessions?${RANGE}&shape=thrash`);
    expect(shape.body.sessions.map((s: { title: string }) => s.title)).toEqual(["session 2"]);
    const model = await http().get(`/sessions?${RANGE}&model=claude-sonnet-5`);
    expect(model.body.sessions.map((s: { title: string }) => s.title)).toEqual([
      "session 8",
      "session 2",
    ]);
    const range = await http().get("/sessions?start=2026-05-05&end=2026-05-06");
    expect(range.body.sessions.map((s: { title: string }) => s.title)).toEqual([
      "session 4",
      "session 2",
    ]);
    const none = await http().get(`/sessions?${RANGE}&projectPath=Users.demo.Nope`);
    expect(none.body).toEqual({ sessions: [], nextCursor: null });
  });

  it("400s a bad sort, a bad limit, an unknown parameter and a broken cursor", async () => {
    const cases: Array<[string, string]> = [
      ["/sessions?sort=title", "VALIDATION"],
      ["/sessions?limit=0", "VALIDATION"],
      ["/sessions?limit=201", "VALIDATION"],
      ["/sessions?start=yesterday", "VALIDATION"],
      ["/sessions?page=2", "UNKNOWN_FIELD"],
      ["/sessions?cursor=@@@", "INVALID_CURSOR"],
    ];
    for (const [url, code] of cases) {
      const res = await http().get(url);
      expect(res.status, url).toBe(400);
      expect(res.body.error.code, url).toBe(code);
    }
  });
});

describe("GET /sessions/:id", () => {
  it("returns the session with its turns and tool calls", async () => {
    const res = await http().get(`/sessions/${uuid(1)}`);
    expect(res.status).toBe(200);
    expect(res.body.session.id).toBe(uuid(1));
    expect(res.body.session.sidechainToolCalls).toBe(0);
    expect(res.body.session.shapeEvidence).toEqual(["delegation: fixture"]);
    expect(res.body.turns).toEqual([
      {
        idx: 0,
        startedAt: "2026-05-04T10:00:00Z",
        endedAt: "2026-05-04T10:03:00Z",
        promptChars: 120,
        tokens: { input: 600, output: 300 },
        toolCalls: [
          { id: "tc1", name: "Bash", category: "execute", startedAt: "2026-05-04T10:00:00Z", durationMs: 60000, isError: false },
          { id: "tc2", name: "Read", category: "read", startedAt: "2026-05-04T10:00:30Z", durationMs: 60000, isError: false },
        ],
      },
      {
        idx: 1,
        startedAt: "2026-05-04T10:04:00Z",
        endedAt: "2026-05-04T10:10:00Z",
        promptChars: 80,
        tokens: { input: 400, output: 200 },
        toolCalls: [
          { id: "tc3", name: "Edit", category: "write", startedAt: "2026-05-04T10:05:00Z", durationMs: null, isError: true },
        ],
      },
    ]);
  });

  it("never carries prompt text — only its length (03-api.md privacy rule)", async () => {
    const res = await http().get(`/sessions/${uuid(1)}`);
    expect(Object.keys(res.body.turns[0]).sort()).toEqual([
      "endedAt", "idx", "promptChars", "startedAt", "toolCalls", "tokens",
    ].sort());
    expect(Object.keys(res.body.turns[0].toolCalls[0]).sort()).toEqual([
      "category", "durationMs", "id", "isError", "name", "startedAt",
    ]);
    // no free-text field anywhere in the payload, at any depth
    const strings: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === "string") strings.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(res.body);
    expect(strings.some((s) => s.includes("/") && s.startsWith("/"))).toBe(false); // no file paths
    expect(Math.max(...strings.map((s) => s.length))).toBeLessThan(80);
  });

  it("404s an unknown id and a malformed one, naming the id", async () => {
    const unknown = await http().get(`/sessions/${uuid(999)}`);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("NOT_FOUND");
    expect(unknown.body.error.message).toContain(uuid(999));

    const malformed = await http().get("/sessions/not-a-uuid");
    expect(malformed.status).toBe(404);
    expect(malformed.body.error.code).toBe("NOT_FOUND");
  });
});

describe("GET /metadata/ingest", () => {
  it("reports the scan heartbeat and data timestamps, never cached", async () => {
    await pool.query(
      `update ingest_watermark
          set last_scan_at = '2026-08-12T10:00:00Z', last_mtime = '2026-08-12T09:30:00Z'`,
    );
    try {
      const res = await http().get("/metadata/ingest");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        lastScanAt: "2026-08-12T10:00:00.000Z",
        lastDataAt: "2026-08-12T09:30:00.000Z",
        watermarkVersion: expect.any(Number),
      });

      // A moved heartbeat is visible immediately — this endpoint answering
      // stale would defeat its one purpose.
      await pool.query(`update ingest_watermark set last_scan_at = '2026-08-12T10:05:00Z'`);
      const next = await http().get("/metadata/ingest");
      expect(next.body.lastScanAt).toBe("2026-08-12T10:05:00.000Z");
    } finally {
      await pool.query(`update ingest_watermark set last_scan_at = null`);
    }
  });

  it("answers nulls before the first scan, not an error", async () => {
    const res = await http().get("/metadata/ingest");
    expect(res.status).toBe(200);
    expect(res.body.lastScanAt).toBeNull();
  });
});

describe("the endpoints that have no provider yet", () => {
  it("reports the LLM feature off and serves an empty digest, not a 404", async () => {
    const features = await http().get("/metadata/features");
    // timezone rides on this endpoint so the browser can compute its date
    // window in the SERVER's calendar; the suite pins TZ=UTC at line 95.
    expect(features.body).toEqual({ llm: false, llmProvider: "none", timezone: "UTC" });
    const digest = await http().get("/digest/latest");
    expect(digest.status).toBe(200);
    expect(digest.body).toEqual({ digest: null });
  });

  it("503s /ask with LLM_UNAVAILABLE, after validating the question", async () => {
    const res = await http().post("/ask").send({ question: "which project cost the most?" });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("LLM_UNAVAILABLE");

    const bad = await http().post("/ask").send({ question: "" });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("VALIDATION");
    const unknown = await http().post("/ask").send({ question: "hi", tone: "brief" });
    expect(unknown.body.error.code).toBe("UNKNOWN_FIELD");
  });

  it("serves the committed performance budgets", async () => {
    const res = await http().get("/perf/budgets");
    expect(res.status).toBe(200);
    // compared against the file, not a literal: budgets RATCHET, and a
    // hardcoded 50 broke on the first ratchet (M5) — exactly the
    // derive-from-source rule this suite already follows elsewhere
    const committed = JSON.parse(
      readFileSync(join(import.meta.dirname, "..", "..", "..", "perf", "budgets.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(res.body["api.query.warm.p95_ms"]).toBe(committed["api.query.warm.p95_ms"]);
    expect(typeof res.body.loadedAt).toBe("string");
  });
});

describe("inputs that used to reach Postgres and come back as a 500", () => {
  it("400s a date-shaped string that is not a calendar date", async () => {
    const cases: Array<[string, () => request.Test]> = [
      ["/query end", () => query({ metrics: ["sessions.count"], timeDimension: { granularity: null, start: "2026-01-01", end: "2026-06-31" } })],
      ["/query start", () => query({ metrics: ["sessions.count"], timeDimension: { granularity: null, start: "2026-02-30", end: "2026-03-01" } })],
      ["/query filter", () => query({ metrics: ["sessions.count"], filters: [{ field: "session.started_at", op: "GTE", value: "2026-02-30" }], timeDimension: { granularity: null, ...MAY } })],
      ["/sessions", () => http().get("/sessions?start=2026-02-30&end=2026-03-01") as unknown as request.Test],
      ["/metadata/projects", () => http().get("/metadata/projects?start=2026-04-31&end=2026-05-01") as unknown as request.Test],
    ];
    for (const [what, send] of cases) {
      const res = await send();
      expect(res.status, what).toBe(400);
      expect(res.body.error.code, what).toBe("VALIDATION");
    }
    // a real leap day still works — the check rejects overflow, not February
    const leap = await query({
      metrics: ["sessions.count"],
      timeDimension: { granularity: null, start: "2024-02-29", end: "2024-02-29" },
    });
    expect(leap.status).toBe(200);
  });

  it("400 INVALID_CURSOR on a /sessions cursor whose payload is not a (number, uuid)", async () => {
    const forge = (payload: object): string =>
      Buffer.from(JSON.stringify(payload)).toString("base64url");
    const cases = [
      { sortKey: "abc", id: uuid(1) },
      { sortKey: "1", id: "not-a-uuid" },
      { sortKey: "1); drop table sessions --", id: uuid(1) },
    ];
    for (const payload of cases) {
      const res = await http().get(`/sessions?cursor=${forge(payload)}`);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.body.error.code, JSON.stringify(payload)).toBe("INVALID_CURSOR");
    }
    // the table is still there
    expect((await http().get(`/sessions?${RANGE}`)).body.sessions).toHaveLength(8);
  });

  it("415 UNSUPPORTED_MEDIA when the body is not JSON", async () => {
    const res = await http().post("/query").set("Content-Type", "text/plain").send("hello");
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe("UNSUPPORTED_MEDIA");
    expect(res.body.error.message).toContain("application/json");
  });

  it("500 INTERNAL is the answer when the budgets file really is missing", async () => {
    const saved = process.env["PERF_BUDGETS_PATH"];
    process.env["PERF_BUDGETS_PATH"] = "/nonexistent/budgets.json";
    try {
      const res = await http().get("/perf/budgets");
      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe("INTERNAL");
      // no stack trace: the frame shape, not the word "at" (which "that" has)
      expect(JSON.stringify(res.body)).not.toMatch(/at \S+ \(.*:\d+:\d+\)/);
      expect(res.body.error.stack).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env["PERF_BUDGETS_PATH"];
      else process.env["PERF_BUDGETS_PATH"] = saved;
    }
  });

  it("rejects a limit that is a number only to Number()", async () => {
    for (const limit of ["1e2", "0x10", "5.5", " 5"]) {
      const res = await http().get(`/sessions?limit=${encodeURIComponent(limit)}`);
      expect(res.status, limit).toBe(400);
      expect(res.body.error.code, limit).toBe("VALIDATION");
    }
  });
});

describe("the catalog and the cache, over HTTP", () => {
  it("serves the 01-domain.md catalog the frontends build their pickers from", async () => {
    const res = await http().get("/metadata/metrics");
    expect(res.status).toBe(200);
    expect(res.body.metrics).toHaveLength(12);
    const total = res.body.metrics.find((m: { id: string }) => m.id === "tokens.total");
    expect(total).toEqual({
      id: "tokens.total",
      name: "Total tokens",
      unit: "tokens",
      description:
        "Input + output tokens across all requests, including subagents. Cache reads and writes are counted separately.",
      groupBys: ["project", "model"],
    });
    for (const metric of res.body.metrics) expect(metric.aggregate).toBeUndefined();
  });

  it("fresh=1 bypasses the cache read on the GET endpoints too", async () => {
    const stats = app.get(PoolStats);
    await http().get(`/sessions?${RANGE}&limit=1`);
    const cached = stats.queries;
    await http().get(`/sessions?${RANGE}&limit=1`);
    expect(stats.queries).toBe(cached);
    await http().get(`/sessions?${RANGE}&limit=1&fresh=1`);
    expect(stats.queries).toBeGreaterThan(cached);

    const detail = `/sessions/${uuid(1)}`;
    await http().get(detail);
    const detailCached = stats.queries;
    await http().get(detail);
    expect(stats.queries).toBe(detailCached);
    await http().get(`${detail}?fresh=1`);
    expect(stats.queries).toBeGreaterThan(detailCached);
  });

  it("reports active from the response, not from the cache", async () => {
    // a session that ended seconds ago is active even when the cached row was
    // written before it existed
    await pool.query(
      `insert into sessions (id, project_id, started_at, ended_at, turn_count, input_tokens, output_tokens, cache_read_tokens)
       values ($1,'p-beta', now() - interval '2 minutes', now() - interval '10 seconds',1,1,1,0)`,
      [uuid(93)],
    );
    try {
      const res = await http().get(`/sessions/${uuid(93)}`);
      expect(res.body.session.active).toBe(true);
      expect((await http().get(`/sessions/${uuid(1)}`)).body.session.active).toBe(false);
    } finally {
      await pool.query("delete from sessions where id = $1", [uuid(93)]);
    }
  });
});

describe("OpenAPI", () => {
  // 03-api.md's endpoint index, minus the three paths that are deliberately NOT
  // in the document — stated here because the comment this replaces promised
  // they would arrive with M5 and M8, and both milestones have landed:
  //   /metrics    Prometheus exposition, not JSON (@ApiExcludeEndpoint)
  //   /mcp        JSON-RPC, not the REST envelope this spec describes
  //   /otel/*     OTLP intake, served by the collector's own contract
  // Both exclusions are logged in DECISIONS.md (M8 review-2c). Nothing here
  // guards a missing rate limiter any more: that moved to rate-limit.e2e, which
  // enumerates from Express's router precisely because THIS document cannot see
  // an excluded controller — which is how /mcp shipped unguarded.
  const PATHS = [
    "/healthz",
    "/query",
    "/metadata/metrics",
    "/metadata/projects",
    "/metadata/features",
    "/metadata/ingest",
    "/sessions",
    "/sessions/{id}",
    "/events",
    "/hooks",
    "/digest/latest",
    "/ask",
    "/perf/budgets",
  ];

  it("documents every endpoint this milestone serves", async () => {
    const res = await http().get("/api-docs-json");
    expect(res.status).toBe(200);
    for (const path of PATHS) expect(Object.keys(res.body.paths)).toContain(path);
  });

  it("documents the request bodies and query parameters, not just the paths", async () => {
    const spec = (await http().get("/api-docs-json")).body;
    expect(spec.paths["/query"].post.requestBody).toBeDefined();
    const documented = spec.paths["/sessions"].get.parameters.map((p: { name: string }) => p.name);
    for (const param of ["cursor", "limit", "sort", "projectPath", "shape", "model", "start", "end", "q", "fresh"])
      expect(documented, param).toContain(param);
  });
});
