#!/usr/bin/env node
// elt-acceptance — the ASSERTING layer for the ELT phase
// (observability.md §4; 06-verification.md §ELT). Exits 1 on any failure.
//
// The three clauses of the acceptance block, in order:
//   1. `analytics.raw_*` rows appear after one sync
//   2. a 7-partition mart backfill is idempotent (re-run → identical rows)
//   3. mart-backed numbers equal query-time numbers on fixtures
//
// Clause 3 is the one that matters most and the one a unit test cannot make:
// it compares a mart built by Dagster against the SAME numbers computed by
// the running API's /query. If those two ever disagree, the dashboard shows a
// different truth depending on which path answered — the exact failure a
// warehouse copy exists to avoid.
//
// Modes: --mode public (marts read the app schema — runs anywhere) or
// --mode analytics (marts read Airbyte's synced copy — needs a sync). The
// gate says "mart tests run in either mode", so this runs in either.
//
// Usage: node scripts/elt-acceptance.mjs [--mode public|analytics] [--api URL]
import { spawn } from "node:child_process";
import { ROOT, parseArgs } from "./lib/obs.mjs";

const args = parseArgs();
const MODE = args.get("mode") ?? "public";
/** A fresh sync lands the watermark within seconds; this bounds "fresh"
 *  loosely enough for a busy machine and tightly enough to notice a sync
 *  that stopped. */
const FRESHNESS_LIMIT_S = 900;
const API = args.get("api") ?? "http://localhost:3001";
if (MODE !== "public" && MODE !== "analytics") {
  console.error(`elt-acceptance: --mode must be public or analytics, got '${MODE}'`);
  process.exit(1);
}

const results = [];
const record = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : ` — ${detail}`}`);
};
const log = (message) => console.log(`▸ ${message}`);

const run = (command, argv, options = {}) =>
  new Promise((resolve) => {
    const child = spawn(command, argv, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], ...options });
    let out = "";
    child.stdout?.on("data", (b) => (out += b));
    child.stderr?.on("data", (b) => (out += b));
    child.on("close", (code) => resolve({ code, out }));
  });

const psql = async (sql) => {
  const result = await run("docker", [
    "compose", "exec", "-T", "postgres",
    "psql", "-U", "saas", "-d", "saasparilla", "-tAc", sql,
  ]);
  if (result.code !== 0) throw new Error(`psql failed: ${result.out.slice(-300)}`);
  return result.out.trim();
};

/** Materializes one partition of both marts through the REAL asset functions,
 *  not a copy of their SQL — a re-implementation here would let the marts and
 *  the acceptance drift while both stayed green. */
const materialize = async (day) =>
  run(
    "uv",
    [
      "run", "--quiet", "python", "-c",
      [
        "import sys",
        "from pipeline.defs.marts import materialize_daily_usage, materialize_tool_stats",
        "materialize_daily_usage(sys.argv[1])",
        "materialize_tool_stats(sys.argv[1])",
      ].join("\n"),
      day,
    ],
    { cwd: `${ROOT}/pipeline`, env: { ...process.env, ELT_SOURCE_SCHEMA: MODE } },
  );

// ---------------------------------------------------------------- clauses

async function clauseRawRowsExist() {
  log("clause 1 — analytics.raw_* rows appear after one sync");
  if (MODE === "public") {
    record(
      "raw_* sync (skipped in public mode, by design)",
      true,
      "the marts read the app schema in this mode; run --mode analytics to assert the sync",
    );
    return;
  }
  // "rows appear after ONE sync" means this clause has to RUN one. Asserting
  // against whatever a previous session happened to leave behind is how a
  // sync that stopped a week ago scores green: the gap check below is
  // structurally blind above the copy's own watermark, so without a fresh
  // sync nothing here can see staleness at all (M7 review, B2).
  log("   running a sync so this clause is about a sync");
  const synced = await run("node", ["scripts/airbyte-setup.mjs", "--sync", "--json"]);
  const summary = synced.code === 0 ? JSON.parse(synced.out) : null;
  record(
    "a sync ran to completion",
    synced.code === 0,
    synced.code === 0 ? (summary.sync?.status ?? "") : synced.out.slice(-200),
  );

  // The connection's CONFIGURED mode, read back from the instance by
  // airbyte-setup (not echoed from its own request body), and enumerated —
  // every stream, whatever the set turns out to be. A connection someone
  // switched to full_refresh would still pass every row-level check below,
  // because a full refresh also lands correct rows; the only thing that
  // notices is asking what mode it is in.
  const streams = summary?.streams ?? [];
  const misconfigured = streams.filter(
    (stream) =>
      stream.syncMode !== "incremental_deduped_history" ||
      (stream.cursorField ?? []).length === 0 ||
      (stream.primaryKey ?? []).length === 0,
  );
  record(
    "every stream is incremental + dedup, on a cursor and a primary key",
    streams.length > 0 && misconfigured.length === 0,
    misconfigured.length === 0
      ? streams.map((s) => `${s.name}:${s.syncMode}@${s.cursorField}`).join(" ")
      : misconfigured.map((s) => `${s.name} is ${s.syncMode}`).join(" | "),
  );

  const counts = await psql(
    "select (select count(*) from analytics.raw_sessions) || ' ' || " +
      "(select count(*) from analytics.raw_tool_calls)",
  );
  const [rawSessions, rawCalls] = counts.split(" ").map(Number);
  record("analytics.raw_* holds rows after a sync", rawSessions > 0 && rawCalls > 0, counts);

  // …and it BEHAVES incrementally, which the configured mode alone does not
  // prove. A second sync immediately after the first must move a TRICKLE (the
  // handful of rows the 30 s ingest sweep added since), not the corpus. This
  // was carried as prose — "a second sync moved 2 rows, not 70,092" — from a
  // manual run for three review rounds before round 5 pointed out that no
  // check measured it.
  log("   running a SECOND sync — incremental means the second one is cheap");
  const resync = await run("node", ["scripts/airbyte-setup.mjs", "--sync", "--json"]);
  const moved = resync.code === 0 ? JSON.parse(resync.out).sync?.rowsSynced : undefined;
  const corpus = rawSessions + rawCalls;
  record(
    "a second sync moves a trickle, not the corpus (incremental, not full refresh)",
    corpus > 0 && typeof moved === "number" && moved * 100 < corpus,
    `${moved} rows moved against ${corpus} in the warehouse`,
  );

  // NOT a raw row-count equality: the app schema is LIVE — the 30 s ingest
  // sweep adds rows while this runs, so the copy is legitimately behind by
  // whatever arrived since the sync. The invariant that actually holds for a
  // cursor-based incremental sync is "no gaps BELOW the copy's own
  // high-water mark": every source row the sync could have seen is present.
  // (Comparing bare counts failed here first, reporting a 37-row deficit
  // that was just this session's own transcripts being ingested.)
  for (const [table, cursor] of [
    ["sessions", "ended_at"],
    ["tool_calls", "started_at"],
  ]) {
    const missing = Number(
      await psql(
        `select count(*) from public.${table} src ` +
          `where src.${cursor} <= (select max(${cursor}) from analytics.raw_${table}) ` +
          `  and not exists (select 1 from analytics.raw_${table} w where w.id::text = src.id::text)`,
      ),
    );
    const below = Number(
      await psql(
        `select count(*) from public.${table} ` +
          `where ${cursor} <= (select max(${cursor}) from analytics.raw_${table})`,
      ),
    );
    record(
      `every ${table} row below the sync watermark is in the warehouse`,
      below > 0 && missing === 0,
      `${below - missing}/${below} present`,
    );

    // …and the watermark itself is recent. The gap check above cannot see
    // rows ABOVE the watermark, so on its own it calls a week-stale copy
    // perfect. This is the half that notices the sync stopped.
    // An EMPTY warehouse table would make the lag expression coalesce to 0 —
    // vacuously "fresh". Assert the watermark exists before trusting it.
    const watermark = await psql(
      `select coalesce(max(${cursor})::text, 'NONE') from analytics.raw_${table}`,
    );
    record(
      `analytics.raw_${table} has a watermark to be fresh against`,
      watermark !== "NONE",
      watermark,
    );
    const lagSeconds = Number(
      await psql(
        `select coalesce(extract(epoch from ` +
          `(select max(${cursor}) from public.${table}) - ` +
          `(select max(${cursor}) from analytics.raw_${table})), 0)::int`,
      ),
    );
    record(
      `the ${table} copy is fresh, not merely gap-free`,
      lagSeconds < FRESHNESS_LIMIT_S,
      `${lagSeconds}s behind the app schema (limit ${FRESHNESS_LIMIT_S}s)`,
    );
  }
}

/** The custom connector's landed table (T8.3). Nothing else in the repo
 *  mentions it, so without this its 26 rows were attested only by prose. */
async function clauseCustomConnectorTable() {
  if (MODE !== "analytics") return;
  log("clause 1b — the custom connector's own stream landed");
  const exists = await psql(
    "select count(*) from information_schema.tables " +
      "where table_schema = 'analytics' and table_name = 'raw_daily_usage'",
  );
  if (exists !== "1") {
    record(
      "analytics.raw_daily_usage exists (run scripts/airbyte-register-connector.mjs --sync)",
      false,
      "table absent",
    );
    return;
  }
  const shape = await psql(
    "select count(*) || ' ' || count(distinct ts) from analytics.raw_daily_usage",
  );
  const [rowCount, dayCount] = shape.split(" ").map(Number);
  // One row per day is the invariant its primary key rests on — the earlier
  // per-project key collapsed 22 of 30 records here (M7 review).
  record(
    "analytics.raw_daily_usage holds exactly one row per day",
    rowCount > 0 && rowCount === dayCount,
    `${rowCount} rows / ${dayCount} distinct days`,
  );
}

/** Seven consecutive days that actually contain data, so the backfill is not
 *  idempotent merely by being empty (an all-zero backfill re-runs identically
 *  and proves nothing). */
async function busiestWeek() {
  // From the table the marts actually read: in analytics mode, choosing the
  // week from the app schema would pick a window the mart's source may not
  // even cover.
  const table = MODE === "analytics" ? "analytics.raw_sessions" : "public.sessions";
  const day = await psql(
    "select to_char(date_trunc('day', started_at at time zone 'UTC'), 'YYYY-MM-DD') as d " +
      `from ${table} group by 1 order by count(*) desc limit 1`,
  );
  // …and never running into today. Clause 1 permits the warehouse copy to
  // lag by up to FRESHNESS_LIMIT_S, so a window touching the present would
  // compare a mart built from a legitimately-behind copy against a live
  // /query and fail intermittently on today's row.
  const latestAllowed = new Date();
  latestAllowed.setUTCDate(latestAllowed.getUTCDate() - 2);
  const start = new Date(`${day}T00:00:00Z`);
  const lastStart = new Date(latestAllowed);
  lastStart.setUTCDate(lastStart.getUTCDate() - 6);
  const anchor = start > lastStart ? lastStart : start;

  const days = [];
  for (let offset = 0; offset < 7; offset += 1) {
    const date = new Date(anchor);
    date.setUTCDate(date.getUTCDate() + offset);
    days.push(date.toISOString().slice(0, 10));
  }
  return days;
}

/** md5 over every mart column in the window, plus the count of rows that
 *  SURVIVED the concatenation. `string_agg` skips NULLs silently, so a row
 *  nulled by one null column would drop out of the hash while `count(*)` still
 *  counted it — invisible here, because both runs of an idempotent backfill
 *  would drop the same row. Clause 3's round-trips are guarded the same way;
 *  this is the fourth one (M7 review round 6). */
const martSnapshot = async (days) => {
  const raw = await psql(
    "select count(*) filter (where row is not null) || '/' || count(*) || ':' || " +
      "md5(string_agg(row, '|' order by row)) from (" +
      // EVERY column: a hash that omits one cannot see non-determinism in it.
      "  select day::text || ':' || project_id || ':' || sessions || ':' || input_tokens || ':' || " +
      "         output_tokens || ':' || cache_read_tokens || ':' || cache_creation_tokens || ':' || " +
      "         coalesce(est_cost_usd::text, 'null') as row" +
      `  from analytics.mart_daily_usage where day between '${days[0]}'::date and '${days[6]}'::date` +
      "  union all" +
      "  select day::text || ':' || tool_name || ':' || calls || ':' || errors || ':' || " +
      "         duration_ms_sum || ':' || coalesce(duration_ms_p95::text, 'null')" +
      `  from analytics.mart_tool_stats where day between '${days[0]}'::date and '${days[6]}'::date` +
      ") s",
  );
  const [counts, hash] = raw.split(":");
  const [survived, total] = counts.split("/").map(Number);
  return { survived, total, hash };
};

async function clauseBackfillIsIdempotent(days) {
  log(`clause 2 — a 7-partition backfill is idempotent (${days[0]} … ${days[6]})`);
  for (const day of days) {
    const result = await materialize(day);
    if (result.code !== 0) throw new Error(`materialize ${day} failed: ${result.out.slice(-400)}`);
  }
  const first = await martSnapshot(days);
  // Scoped to the WINDOW: counting whole tables lets rows from an earlier run
  // satisfy "the backfill produced rows" for an entirely empty week, which
  // would make the idempotency comparison vacuous (M7 review round 3).
  const rows = Number(
    await psql(
      `select (select count(*) from analytics.mart_daily_usage ` +
        `  where day between '${days[0]}'::date and '${days[6]}'::date) + ` +
        `(select count(*) from analytics.mart_tool_stats ` +
        `  where day between '${days[0]}'::date and '${days[6]}'::date)`,
    ),
  );
  // Positive precondition: an empty mart hashes identically forever.
  record("the backfill produced rows to compare", rows > 0, `${rows} mart rows`);
  // …and every one of them is IN the hash. A row nulled by one null column is
  // skipped by string_agg, and skipped identically on the re-run, so the
  // idempotency comparison below would not notice it went missing.
  record(
    "every mart row is inside the snapshot hash",
    first.total > 0 && first.survived === first.total,
    `${first.survived} of ${first.total} rows hashed`,
  );

  for (const day of days) await materialize(day);
  const second = await martSnapshot(days);
  record(
    "re-running all 7 partitions reproduces identical rows",
    first.hash === second.hash,
    `${first.hash} vs ${second.hash}`,
  );

  // Deleting a mart and re-materializing reproduces it (IMPLEMENTATION T8.2 AC).
  await psql(`delete from analytics.mart_daily_usage where day = '${days[3]}'::date`);
  const afterDelete = await martSnapshot(days);
  record("deleting one partition actually changes the snapshot", afterDelete.hash !== first.hash, "guard");
  await materialize(days[3]);
  record(
    "re-materializing the deleted partition restores it exactly",
    (await martSnapshot(days)).hash === first.hash,
  );
}

async function queryApi(body) {
  const res = await fetch(`${API}/query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // 500 is the API's documented cap; a 7-day window of daily rows is far
    // under it, and asking for more is a 400 rather than a bigger page.
    body: JSON.stringify({ limit: 500, ...body }),
  });
  if (!res.ok) throw new Error(`POST /query → ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

/** Money on both sides at the mart's own scale — numeric(14,6) — because a
 *  float round-trip through JSON would manufacture a mismatch. `null` is a
 *  VALUE here, not a missing row: 01-domain.md says a day whose models all
 *  lack a published price costs null, never 0, and comparing as strings keeps
 *  that distinction visible instead of collapsing it to Number(null) === 0. */
const costKey = (value) => (value === null || value === undefined ? "null" : Number(value).toFixed(6));

// Every mart column is either COMPARED against /query below or declared
// MART_ONLY, and `clauseEveryMartColumnIsClassified` enumerates the columns
// from information_schema to prove the partition is TOTAL. Stating the
// compared set in prose is how the same defect landed twice: round 4 found
// three columns excused by a false docstring claim, and round 5 found
// `errors` excused by the claim that replaced it. A new mart column now fails
// this run until someone classifies it.
const COMPARED = {
  mart_daily_usage: ["sessions", "input_tokens", "output_tokens", "cache_read_tokens", "est_cost_usd"],
  // errors is compared as errors/calls — the catalog publishes the RATE
  // (tools.error_rate), and the mart stores the two counts it is made of.
  mart_tool_stats: ["calls", "errors"],
};
const MART_ONLY = {
  // No catalog metric reads it: cache.hit_ratio is cache_read ÷ (cache_read +
  // input), so cache_creation_tokens has nothing on the /query side.
  mart_daily_usage: ["cache_creation_tokens"],
  // No catalog metric is sum-of-duration or a duration percentile. `focus.time`
  // IS seconds over tool_calls, but it MERGES overlapping intervals with a 30 s
  // floor — the mart's plain sum cannot reconstruct it, and the mart has no
  // interval column to merge. Both are pinned at unit level in test_marts.py.
  mart_tool_stats: ["duration_ms_sum", "duration_ms_p95"],
};
/** The partition key and the provenance stamp — not measurements, so not
 *  candidates for comparison in either direction. */
const NOT_A_MEASURE = ["day", "project_id", "tool_name", "materialized_at"];

async function clauseEveryMartColumnIsClassified() {
  // EVERY mart table, matched by prefix — not a hardcoded pair. Naming the
  // tables here would move the very defect this check exists to catch up one
  // level: a third mart's columns would be classified by nobody and the run
  // would stay green (M7 review round 6 proved it by creating one).
  const rows = (
    await psql(
      "select table_name || ':' || column_name from information_schema.columns " +
        "where table_schema = 'analytics' and table_name like 'mart\\_%' " +
        "order by table_name, ordinal_position",
    )
  )
    .split("\n")
    .filter((line) => line.trim() !== "");

  const problems = [];
  for (const row of rows) {
    const [table, column] = row.split(":");
    if (NOT_A_MEASURE.includes(column)) continue;
    const compared = (COMPARED[table] ?? []).includes(column);
    const martOnly = (MART_ONLY[table] ?? []).includes(column);
    if (compared && martOnly) problems.push(`${row} is in BOTH lists`);
    else if (!compared && !martOnly) problems.push(`${row} is in NEITHER list`);
  }
  // …and every listed column must still exist, so a rename cannot leave a
  // stale entry standing in for a column nobody compares.
  const present = new Set(rows);
  for (const [table, columns] of [...Object.entries(COMPARED), ...Object.entries(MART_ONLY)])
    for (const column of columns)
      if (!present.has(`${table}:${column}`)) problems.push(`${table}:${column} is listed but absent`);

  record(
    "every mart column is either compared to /query or declared mart-only",
    rows.length > 0 && problems.length === 0,
    problems.join(" | ") || `${rows.length} columns classified`,
  );
}

/** A mart→text round-trip, with the row count asserted rather than trusted.
 *
 *  Each of these builds a row by `||`-concatenation, and ONE null column makes
 *  the WHOLE row null: psql prints a blank line and the filter here drops it,
 *  turning a present partition into "absent from the mart" — a correct mart
 *  reported as an un-materialized one. Two mart columns are nullable
 *  (est_cost_usd, duration_ms_p95), so this is reachable rather than
 *  theoretical, and the callers coalesce. This asserts the rows SURVIVED
 *  instead of leaving that to the coalesces being right. */
async function martRows(label, selectSql, countSql) {
  const lines = (await psql(selectSql)).split("\n").filter((line) => line.trim() !== "");
  const expected = Number(await psql(countSql));
  record(
    `every ${label} row survived the text round-trip`,
    expected > 0 && lines.length === expected,
    `${lines.length} of ${expected}`,
  );
  return lines;
}

async function clauseMartEqualsQueryTime(days) {
  log("clause 3 — mart-backed numbers equal query-time numbers");
  const window = { granularity: "day", start: days[0], end: days[6] };

  // The mart's day is a UTC day; the API buckets in the SERVER's timezone
  // (query.service.ts reads process.env.TZ). Comparing a UTC mart against
  // America/New_York buckets compares different windows and manufactures a
  // product bug out of a configuration difference — the M5 lesson, exactly.
  // So: assert the precondition, and say how to fix it rather than skipping.
  const probe = await queryApi({ metrics: ["sessions.count"], timeDimension: window });
  const tz = probe.annotations?.timezone;
  if (tz !== "UTC") {
    record(
      "the API buckets in UTC, so its days are the mart's days",
      false,
      `API timezone is ${tz} — restart it with TZ=UTC (the mart's day is a UTC day by definition)`,
    );
    return;
  }
  record("the API buckets in UTC, so its days are the mart's days", true, tz);

  // Which columns are in scope is not decided here in prose — COMPARED and
  // MART_ONLY above are checked against information_schema, so this comparison
  // and its completeness claim cannot drift apart.
  await clauseEveryMartColumnIsClassified();

  // Two comparisons, because they fail differently. Per-day totals catch a
  // wrong aggregate; a single project's series catches a wrong GROUP.
  const totals = await queryApi({
    metrics: ["sessions.count", "tokens.total", "tokens.output", "tokens.cache_read", "cost.estimated"],
    timeDimension: window,
  });
  const byDay = new Map(
    (totals.rows ?? []).map((row) => [
      row.ts,
      {
        sessions: Number(row["sessions.count"]),
        tokens: Number(row["tokens.total"]),
        output: Number(row["tokens.output"]),
        cacheRead: Number(row["tokens.cache_read"]),
        // NOT Number(...): a null cost is a value the app defines (never 0),
        // and Number(null) would quietly make it one.
        cost: costKey(row["cost.estimated"]),
      },
    ]),
  );
  record("the API returned daily rows to compare", byDay.size > 0, `${byDay.size} days`);

  const window7 = `where day between '${days[0]}'::date and '${days[6]}'::date`;
  const martDaily = await martRows(
    "mart daily",
    // group by the bare column, then build the string — `group by 1` over a
    // concatenation containing aggregates is a Postgres error, not a shape.
    // The cost is coalesced because it is nullable and one null column nulls
    // the whole concatenation; martRows() asserts none went missing anyway.
    "select day::text || ':' || sum(sessions)::text || ':' || " +
      "sum(input_tokens + output_tokens)::text || ':' || sum(output_tokens)::text || ':' || " +
      "sum(cache_read_tokens)::text || ':' || " +
      "coalesce(round(sum(est_cost_usd), 6)::text, 'NULL') " +
      `from analytics.mart_daily_usage ${window7} group by day order by day`,
    `select count(distinct day) from analytics.mart_daily_usage ${window7}`,
  );

  const mismatches = [];
  for (const line of martDaily) {
    const [day, sessions, tokens, output, cacheRead, cost] = line.split(":");
    const api = byDay.get(day);
    if (api === undefined) {
      mismatches.push(`${day}: absent from /query`);
      continue;
    }
    for (const [label, mart, fromApi] of [
      ["sessions", Number(sessions), api.sessions],
      ["tokens", Number(tokens), api.tokens],
      ["output", Number(output), api.output],
      ["cache_read", Number(cacheRead), api.cacheRead],
      // Money as a string on both sides (see costKey): "null" and "0.000000"
      // are different answers, and the app's rule is that they must stay so.
      ["cost", costKey(cost === "NULL" ? null : cost), api.cost],
    ]) {
      if (mart !== fromApi) mismatches.push(`${day}: ${label} mart ${mart} vs api ${fromApi}`);
    }
  }
  // EQUALITY, not containment. Iterating the mart and looking each day up in
  // /query is a subset check: a day present in /query and MISSING from the
  // mart is never visited, so an un-materialized partition passes silently.
  // The M7 review proved it by deleting a day and watching every clause-3
  // check still report PASS.
  const martDays = new Set(martDaily.map((line) => line.split(":")[0]));
  const apiDays = new Set(byDay.keys());
  const onlyApi = [...apiDays].filter((day) => !martDays.has(day));
  const onlyMart = [...martDays].filter((day) => !apiDays.has(day));
  record(
    "the mart and /query cover exactly the same days",
    onlyApi.length === 0 && onlyMart.length === 0,
    onlyApi.length + onlyMart.length === 0
      ? `${martDays.size} days both sides`
      : `only in /query: ${onlyApi.join(",") || "none"}; only in mart: ${onlyMart.join(",") || "none"}`,
  );

  record(
    `every mart day matches /query totals (${martDaily.length} days)`,
    mismatches.length === 0,
    mismatches.slice(0, 3).join(" | "),
  );

  // One project by ID. `groupBy: project` labels rows with the leaf NAME, and
  // names collide (27 projects on this machine are called "1" — DECISIONS
  // 2026-08-12 M3), so a label join would silently compare the wrong rows.
  const project = await psql(
    "select project_id from analytics.mart_daily_usage " +
      `where day between '${days[0]}'::date and '${days[6]}'::date ` +
      "group by 1 order by sum(sessions) desc limit 1",
  );
  const single = await queryApi({
    metrics: ["sessions.count", "tokens.total"],
    filters: [{ field: "project.id", op: "EQ", value: project }],
    timeDimension: window,
  });
  const singleByDay = new Map(
    (single.rows ?? []).map((row) => [
      row.ts,
      { sessions: Number(row["sessions.count"]), tokens: Number(row["tokens.total"]) },
    ]),
  );
  const martSingle = await martRows(
    "one project's",
    "select day::text || ':' || sessions || ':' || (input_tokens + output_tokens) " +
      `from analytics.mart_daily_usage where project_id = '${project}' ` +
      `and day between '${days[0]}'::date and '${days[6]}'::date order by 1`,
    `select count(*) from analytics.mart_daily_usage where project_id = '${project}' ` +
      `and day between '${days[0]}'::date and '${days[6]}'::date`,
  );

  const single_mismatches = [];
  // Day-set equality here too: iterating only the mart is the same subset
  // shape B1 condemned, one level down.
  const singleMartDays = new Set(martSingle.map((line) => line.split(":")[0]));
  for (const day of singleByDay.keys())
    if (!singleMartDays.has(day)) single_mismatches.push(`${day}: in /query, absent from the mart`);
  for (const line of martSingle) {
    const [day, sessions, tokens] = line.split(":");
    const api = singleByDay.get(day);
    if (api === undefined || api.sessions !== Number(sessions) || api.tokens !== Number(tokens))
      single_mismatches.push(`${day}: mart ${sessions}/${tokens} vs api ${api?.sessions}/${api?.tokens}`);
  }
  record(
    `one project's series matches /query filtered by id (${martSingle.length} days, ${project})`,
    martSingle.length > 0 && single_mismatches.length === 0,
    single_mismatches.slice(0, 3).join(" | "),
  );

  // mart_tool_stats was inside the idempotency hash but had never been
  // compared to the API at all — a whole mart could have been wrong and both
  // other clauses would still pass (M7 review).
  const tools = await queryApi({
    metrics: ["tools.calls", "tools.error_rate"],
    groupBy: "tool",
    timeDimension: window,
  });
  const apiTools = new Map(
    (tools.rows ?? []).map((row) => [
      `${row.ts}:${row.group}`,
      { calls: Number(row["tools.calls"]), errorRate: row["tools.error_rate"] },
    ]),
  );
  const martTools = await martRows(
    "mart_tool_stats",
    // ORDERED: without it Postgres returns heap order, so the mismatches a
    // failure names vary run to run and the quoted evidence is not
    // reproducible (M7 review round 6 hit exactly that).
    "select day::text || ':' || tool_name || ':' || calls || ':' || errors " +
      `from analytics.mart_tool_stats ${window7} order by day, tool_name`,
    `select count(*) from analytics.mart_tool_stats ${window7}`,
  );

  const toolMismatch = [];
  let daysWithErrors = 0;
  for (const line of martTools) {
    const [day, tool, calls, errors] = line.split(":");
    const api = apiTools.get(`${day}:${tool}`);
    if (api === undefined) {
      toolMismatch.push(`${day}:${tool}: absent from /query`);
      continue;
    }
    if (Number(errors) > 0) daysWithErrors += 1;
    if (api.calls !== Number(calls))
      toolMismatch.push(`${day}:${tool}: calls mart ${calls} vs api ${api.calls}`);
    // The catalog publishes the RATE, not the count, and errors/calls IS that
    // rate: sum(case when is_error…)::float8 / count(*). Compared exactly, not
    // within a tolerance — both sides are the correctly-rounded double of the
    // same rational of two small integers, verified over all 96 rows of the
    // window. `errors` was the last mart column with a counterpart that
    // nothing compared: inverting it to count SUCCESSES left the whole gate
    // green (M7 review round 5).
    const martRate = Number(errors) / Number(calls);
    if (martRate !== Number(api.errorRate))
      toolMismatch.push(`${day}:${tool}: error_rate mart ${martRate} vs api ${api.errorRate}`);
  }
  // Positive precondition: if nothing in the window errored, every rate is 0
  // on both sides and the comparison above proves nothing about `errors`.
  record(
    "the window contains tool errors, so the error-rate comparison is not vacuous",
    daysWithErrors > 0,
    `${daysWithErrors} of ${martTools.length} tool-days have errors`,
  );
  record(
    `mart_tool_stats matches /query tools.calls and tools.error_rate (${martTools.length} rows)`,
    martTools.length > 0 && toolMismatch.length === 0 && apiTools.size === martTools.length,
    toolMismatch.slice(0, 2).join(" | ") || `api ${apiTools.size} rows vs mart ${martTools.length}`,
  );
}

// ---------------------------------------------------------------- main

try {
  log(`mode: ${MODE} (marts read ${MODE === "analytics" ? "analytics.raw_*" : "the app schema"})`);
  // Prove the mode reached the subprocess. Because the warehouse copy is
  // faithful, an analytics run whose env var failed to propagate would report
  // an identical, entirely green result while having read the app schema —
  // the run would be asserting nothing about Airbyte at all (M7 review).
  const resolved = await run(
    "uv",
    ["run", "--quiet", "python", "-c", "from pipeline.defs.marts import source_table; print(source_table('sessions'))"],
    { cwd: `${ROOT}/pipeline`, env: { ...process.env, ELT_SOURCE_SCHEMA: MODE } },
  );
  const expected = MODE === "analytics" ? 'analytics."raw_sessions"' : 'public."sessions"';
  record(
    `the marts really read ${expected} in ${MODE} mode`,
    resolved.out.includes(expected),
    resolved.out.trim().split("\n").pop(),
  );
  await clauseRawRowsExist();
  await clauseCustomConnectorTable();
  const days = await busiestWeek();
  await clauseBackfillIsIdempotent(days);
  await clauseMartEqualsQueryTime(days);
} catch (e) {
  record("the acceptance run completed", false, e.message);
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
