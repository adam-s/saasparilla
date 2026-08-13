// The bucketing timezone, exercised in more than one zone.
//
// Every other suite pins TZ=UTC so its numbers are stable. That is right for
// them and it left this whole class of bug invisible: until now nothing in the
// repo proved that changing the configured zone changes the buckets, or that it
// changes them the way the zone says. `pipeline/tests/test_marts.py` does
// exactly this for the marts (three Postgres session zones, one asserted
// result) and it is the only such test in the repo; this is its counterpart for
// the query plane.
//
// Three sessions, one calendar day apart in no zone at all — chosen so that
// UTC, New York and Tokyo each split them differently. If bucketing silently
// ignored the setting, all three would agree and this file would go green while
// asserting nothing, so the assertion is that the three answers DIFFER.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import type { Pool } from "pg";
import { bootTestApp } from "./support.ts";

let app: INestApplication;
let pool: Pool;

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Instants picked so each zone below files them on different calendar days:
 *  02:00Z is the previous evening in New York; 16:00Z and 23:00Z are already
 *  tomorrow in Tokyo. */
const INSTANTS = ["2026-05-04T02:00:00Z", "2026-05-04T16:00:00Z", "2026-05-04T23:00:00Z"];

/** Chile moves its clock AT LOCAL MIDNIGHT (2026-09-06 00:00 → 01:00), which is
 *  precisely where query.sql.ts builds every day boundary. These two instants
 *  bracket that transition by half an hour on each side. */
const DST_INSTANTS = ["2026-09-06T03:30:00Z", "2026-09-06T04:30:00Z"];

async function seed(db: Pool): Promise<void> {
  await db.query(`insert into projects (id, path, name) values ('p-tz', 'Users.demo.tz', 'tz')`);
  for (const [index, startedAt] of DST_INSTANTS.entries())
    await db.query(
      `insert into sessions (id, project_id, title, model, started_at, ended_at, turn_count,
                             input_tokens, output_tokens, cache_read_tokens,
                             cache_creation_tokens, est_cost_usd, shape, shape_evidence)
       values ($1,'p-tz',$2,'claude-opus-5',$3,$3::timestamptz + interval '1 min',1,
               10,5,0,0,0.01,'one-shot','["fixture"]'::jsonb)`,
      [uuid(index + 90), `dst ${index + 1}`, startedAt],
    );
  for (const [index, startedAt] of INSTANTS.entries())
    await db.query(
      `insert into sessions (id, project_id, title, model, started_at, ended_at, turn_count,
                             input_tokens, output_tokens, cache_read_tokens,
                             cache_creation_tokens, est_cost_usd, shape, shape_evidence)
       values ($1,'p-tz',$2,'claude-opus-5',$3,$3::timestamptz + interval '1 min',1,
               10,5,0,0,0.01,'one-shot','["fixture"]'::jsonb)`,
      [uuid(index + 1), `session ${index + 1}`, startedAt],
    );
}

beforeAll(async () => {
  ({ app, pool } = await bootTestApp({
    database: "saasparilla_timezone_e2e",
    redisDb: 2, // next free DOWN from 15; registry in support.ts
    env: { DIGEST_ENABLED: "false", LLM_PROVIDER: "none", TZ: "UTC" },
    seed,
  }));
}, 120_000);

afterEach(() => {
  delete process.env["ANALYTICS_TZ"];
});

afterAll(async () => {
  delete process.env["ANALYTICS_TZ"];
  await app.close();
  await pool.end();
});

/** Day buckets for the fixture window, under `timezone`. `fresh` bypasses the
 *  response cache — belt and braces, since the cache key already includes the
 *  zone and a shared entry across zones would be its own bug. */
async function daysUnder(timezone: string): Promise<{ days: Record<string, number>; tz: string }> {
  process.env["ANALYTICS_TZ"] = timezone;
  const response = await request(app.getHttpServer())
    .post("/query")
    .send({
      metrics: ["sessions.count"],
      timeDimension: { granularity: "day", start: "2026-05-01", end: "2026-05-10" },
      fresh: true,
    })
    .expect(200);
  const days: Record<string, number> = {};
  for (const row of response.body.rows) days[row.ts as string] = row["sessions.count"] as number;
  return { days, tz: response.body.annotations.timezone as string };
}

describe("bucketing follows the configured timezone", () => {
  it("files the same three sessions on different days in UTC, New York and Tokyo", async () => {
    const utc = await daysUnder("UTC");
    const newYork = await daysUnder("America/New_York");
    const tokyo = await daysUnder("Asia/Tokyo");

    // The shared assumption FIRST: every response must name the zone it used,
    // or the row comparisons below are comparing unknowns (the M7 retro rule,
    // and the exact check that explained MCP's 1,664 against REST's 1,662).
    expect([utc.tz, newYork.tz, tokyo.tz]).toEqual(["UTC", "America/New_York", "Asia/Tokyo"]);

    // 02:00Z is 22:00 on the 3rd in New York; 16:00Z and 23:00Z are the 5th in
    // Tokyo. Same three rows, three different days.
    expect(utc.days).toEqual({ "2026-05-04": 3 });
    expect(newYork.days).toEqual({ "2026-05-03": 1, "2026-05-04": 2 });
    expect(tokyo.days).toEqual({ "2026-05-04": 1, "2026-05-05": 2 });

    // Stated as an inequality too: if the setting were ignored, the three
    // objects above would be identical and each individual assertion would
    // have to be wrong in the same way to hide it.
    expect(utc.days).not.toEqual(newYork.days);
    expect(newYork.days).not.toEqual(tokyo.days);
  }, 60_000);

  it("moves the window edges too, not just the labels", async () => {
    // A window that ENDS on the 4th excludes the 23:00Z session in Tokyo (it is
    // the 5th there) but includes it in UTC. Bucketing and range filtering are
    // separate code paths in query.sql.ts — one honouring the zone while the
    // other did not would produce rows that do not add up to their own total.
    const total = async (timezone: string, end: string): Promise<number> => {
      process.env["ANALYTICS_TZ"] = timezone;
      const response = await request(app.getHttpServer())
        .post("/query")
        .send({
          metrics: ["sessions.count"],
          timeDimension: { granularity: null, start: "2026-05-01", end },
          fresh: true,
        })
        .expect(200);
      return (response.body.rows[0]?.["sessions.count"] as number) ?? 0;
    };

    expect(await total("UTC", "2026-05-04")).toBe(3);
    expect(await total("Asia/Tokyo", "2026-05-04")).toBe(1);
    expect(await total("America/New_York", "2026-05-04")).toBe(3);
    // …and New York's extra day at the front is inside the window only when the
    // window reaches it.
    expect(await total("America/New_York", "2026-05-03")).toBe(1);
  }, 60_000);
});

describe("a zone whose clock moves at midnight", () => {
  it("partitions the transition day exactly — no session lost, none counted twice", async () => {
    // America/Santiago springs forward AT 00:00, so the local midnight that
    // every day boundary is built from does not exist on 2026-09-06. Whatever
    // Postgres resolves that to, the invariant must hold: consecutive day
    // windows have to tile the combined window — otherwise a session in the
    // missing hour is dropped (gap) or counted twice (overlap), and the daily
    // chart silently disagrees with its own total.
    const count = async (start: string, end: string): Promise<number> => {
      process.env["ANALYTICS_TZ"] = "America/Santiago";
      const response = await request(app.getHttpServer())
        .post("/query")
        .send({
          metrics: ["sessions.count"],
          timeDimension: { granularity: null, start, end },
          fresh: true,
        })
        .expect(200);
      return (response.body.rows[0]?.["sessions.count"] as number) ?? 0;
    };

    const fifth = await count("2026-09-05", "2026-09-05");
    const sixth = await count("2026-09-06", "2026-09-06");
    const both = await count("2026-09-05", "2026-09-06");

    // Positive precondition: both days must actually contain something, or
    // 0 + 0 === 0 would satisfy the invariant while proving nothing.
    expect(both).toBe(2);
    expect(fifth + sixth).toBe(both);
    expect(fifth).toBeGreaterThan(0);
    expect(sixth).toBeGreaterThan(0);
  }, 60_000);
});

describe("the configured zone is published, not guessed", () => {
  it("GET /metadata/features reports the zone the query plane buckets in", async () => {
    // The browser computes its date window before it can issue a query, so the
    // zone has to be knowable without one. This is the endpoint that makes the
    // web app's window and the server's buckets the same calendar.
    process.env["ANALYTICS_TZ"] = "Asia/Tokyo";
    const features = await request(app.getHttpServer()).get("/metadata/features").expect(200);
    expect(features.body.timezone).toBe("Asia/Tokyo");

    const { tz } = await daysUnder("Asia/Tokyo");
    expect(features.body.timezone).toBe(tz);
  });
});
