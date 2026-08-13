// e2e against the dockerized Postgres/Redis (06-verification.md §Ingest).
// Uses a schema-scoped test database so it never disturbs the maintainer's
// ingested data.
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { migrate } from "../migrations/migrate.ts";
import { ImporterService } from "../src/ingest/importer.service.ts";
import { ScannerService } from "../src/ingest/scanner.service.ts";
import { EventsService } from "../src/ingest/events.service.ts";
import { ConfigService } from "@nestjs/config";
import { KafkaProducer } from "../src/pipeline/kafka.producer.ts";
import { OutboxService } from "../src/pipeline/outbox.service.ts";

const ADMIN_URL =
  process.env["DATABASE_URL"] ?? "postgresql://saas:saas@localhost:5434/saasparilla";
const TEST_DB = "saasparilla_test";
const TEST_URL = ADMIN_URL.replace(/\/[^/]+$/, `/${TEST_DB}`);

let pool: Pool;
let scanner: ScannerService;
let events: EventsService;
let fixtureDir: string;

const T = (offsetSec: number): string => new Date(Date.parse("2026-05-01T10:00:00Z") + offsetSec * 1000).toISOString();

function writeTranscript(dir: string, sessionId: string, extra: object[] = []): void {
  const records: object[] = [
    { type: "ai-title", aiTitle: "demo session", sessionId },
    {
      type: "user",
      uuid: "u1",
      timestamp: T(0),
      sessionId,
      gitBranch: "main",
      version: "2.1.0",
      message: { role: "user", content: [{ type: "text", text: "do the thing" }] },
    },
    {
      type: "assistant",
      uuid: "a1",
      requestId: "req1",
      timestamp: T(5),
      sessionId,
      message: {
        model: "claude-opus-5",
        usage: { input_tokens: 100, output_tokens: 40, cache_read_input_tokens: 500 },
        content: [{ type: "tool_use", id: `toolu_${sessionId.slice(0, 8)}`, name: "Bash", input: {} }],
      },
    },
    {
      type: "user",
      timestamp: T(9),
      sessionId,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: `toolu_${sessionId.slice(0, 8)}` }],
      },
      toolUseResult: { durationMs: 1200 },
    },
    ...extra,
  ];
  writeFileSync(join(dir, `${sessionId}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

beforeAll(async () => {
  const admin = new Pool({ connectionString: ADMIN_URL });
  await admin.query(`drop database if exists ${TEST_DB}`);
  await admin.query(`create database ${TEST_DB}`);
  await admin.end();
  await migrate(TEST_URL, join(import.meta.dirname, "..", "migrations"));

  pool = new Pool({ connectionString: TEST_URL });
  const importer = new ImporterService(pool);
  scanner = new ScannerService(pool, importer);
  // TRANSPORT=direct: this suite asserts what lands in `events`, and the
  // Kafka path deliberately leaves that write to the scrubber. The Kafka
  // journey has its own suite (pipeline.e2e.test.ts).
  const config = new ConfigService({ TRANSPORT: "direct" });
  events = new EventsService(pool, new OutboxService(pool, new KafkaProducer(config)), config);

  fixtureDir = mkdtempSync(join(tmpdir(), "saasparilla-e2e-"));
  const projectDir = join(fixtureDir, "-Users-demo-Projects-e2e");
  mkdirSync(projectDir, { recursive: true });
  writeTranscript(projectDir, "11111111-1111-4111-8111-111111111111");
  writeTranscript(projectDir, "22222222-2222-4222-8222-222222222222");
}, 60_000);

afterAll(async () => {
  await pool?.end();
  if (fixtureDir !== undefined) rmSync(fixtureDir, { recursive: true, force: true });
});

const counts = async (): Promise<Record<string, number>> => {
  const q = async (t: string): Promise<number> =>
    Number((await pool.query(`select count(*)::int as n from ${t}`)).rows[0].n);
  return {
    projects: await q("projects"),
    sessions: await q("sessions"),
    turns: await q("turns"),
    tool_calls: await q("tool_calls"),
  };
};

describe("transcript ingest", () => {
  it("imports sessions, turns, and tool calls", async () => {
    const r = await scanner.sweep(fixtureDir);
    expect(r.sessionsUpserted).toBe(2);
    expect(await counts()).toEqual({ projects: 1, sessions: 2, turns: 2, tool_calls: 2 });
  });

  it("is idempotent: a forced re-import yields identical row counts", async () => {
    const before = await counts();
    // clear the watermarks so the identical files are genuinely re-imported
    // (rewriting them is not enough — same size, same mtime second, so the
    // watermark would correctly skip them)
    await pool.query("delete from ingest_files");
    const r = await scanner.sweep(fixtureDir);
    expect(r.sessionsUpserted).toBe(2);
    expect(await counts()).toEqual(before);
  });

  it("redacts a secret that arrived in an AI-generated session title", async () => {
    // The scan path writes Postgres DIRECTLY — the scrubber never sees these
    // strings — so "a secret in a session title is stored redacted"
    // (06-verification §Pipeline) has to be true here, on the path titles
    // actually come from.
    const projectDir = join(fixtureDir, "-Users-demo-Projects-e2e");
    const id = "33333333-3333-4333-8333-333333333333";
    const lines = [
      JSON.stringify({
        type: "ai-title",
        aiTitle: "rotate AKIAIOSFODNN7EXAMPLE after the leak",
        sessionId: id,
      }),
      JSON.stringify({
        type: "user",
        uuid: "u1",
        timestamp: T(0),
        sessionId: id,
        gitBranch: "fix/ghp_012345678901234567890123456789012345",
        message: { role: "user", content: [{ type: "text", text: "go" }] },
      }),
    ];
    const path = join(projectDir, `${id}.jsonl`);
    writeFileSync(path, lines.join("\n") + "\n");
    try {
      // A new file needs no watermark reset — and clearing the whole
      // ingest_files table here would make the NEXT test's "0 files changed"
      // fail, which is how this fixture first broke.
      await scanner.sweep(fixtureDir);
      const row = await pool.query("select title, git_branch from sessions where id = $1", [id]);
      expect(row.rows[0].title).toBe("rotate [REDACTED:aws-key] after the leak");
      expect(row.rows[0].git_branch).toBe("fix/[REDACTED:github-token]");
    } finally {
      rmSync(path, { force: true });
      await pool.query("delete from sessions where id = $1", [id]);
      await pool.query("delete from ingest_files where path = $1", [path]);
    }
  });

  it("skips unchanged files on the next sweep (watermark)", async () => {
    const r = await scanner.sweep(fixtureDir);
    expect(r.filesSeen).toBe(2);
    expect(r.filesChanged).toBe(0);
    expect(r.sessionsUpserted).toBe(0);
  });

  it("a shrinking file triggers a clean re-import", async () => {
    const projectDir = join(fixtureDir, "-Users-demo-Projects-e2e");
    const id = "11111111-1111-4111-8111-111111111111";
    // rewrite shorter: one turn, no tool calls
    writeFileSync(
      join(projectDir, `${id}.jsonl`),
      [
        JSON.stringify({
          type: "user",
          uuid: "u1",
          timestamp: T(0),
          sessionId: id,
          message: { role: "user", content: [{ type: "text", text: "shorter" }] },
        }),
      ].join("\n") + "\n",
    );
    await scanner.sweep(fixtureDir);
    const toolCalls = await pool.query("select count(*)::int as n from tool_calls where session_id = $1", [id]);
    expect(toolCalls.rows[0].n).toBe(0); // stale children were replaced, not merged
  });

  it("keeps rows for a transcript deleted from disk", async () => {
    const before = await counts();
    rmSync(join(fixtureDir, "-Users-demo-Projects-e2e", "22222222-2222-4222-8222-222222222222.jsonl"));
    await scanner.sweep(fixtureDir);
    expect((await counts()).sessions).toBe(before.sessions); // the scan never deletes
  });

  it("counts unknown record types instead of throwing", async () => {
    const projectDir = join(fixtureDir, "-Users-demo-Projects-e2e");
    const id = "33333333-3333-4333-8333-333333333333";
    writeTranscript(projectDir, id, [
      { type: "brand-new-record-type", timestamp: T(20), sessionId: id },
      { type: "another-new-kind", timestamp: T(21), sessionId: id },
    ]);
    const r = await scanner.sweep(fixtureDir);
    expect(r.unrecognized["brand-new-record-type"]).toBe(1);
    expect(r.unrecognized["another-new-kind"]).toBe(1);
  });

  it("bumps the watermark version when a sweep changes anything", async () => {
    const version = async (): Promise<number> =>
      Number((await pool.query("select version from ingest_watermark where id = 1")).rows[0].version);
    const before = await version();
    await scanner.sweep(fixtureDir); // nothing changed
    expect(await version()).toBe(before);
    writeTranscript(join(fixtureDir, "-Users-demo-Projects-e2e"), "44444444-4444-4444-8444-444444444444");
    await scanner.sweep(fixtureDir);
    expect(await version()).toBeGreaterThan(before);
  });
});

describe("event intake", () => {
  it("POST /events semantics: first write stores, second dedupes", async () => {
    const event = {
      insertId: "abc-123",
      type: "toolUsed",
      occurredAt: "2026-08-12T17:00:00.000Z",
      payload: { toolId: "vs-code" },
    };
    expect(await events.ingest(event)).toBe(false); // not deduped
    expect(await events.ingest(event)).toBe(true); // deduped
    const n = await pool.query("select count(*)::int as n from events where insert_id = $1", ["abc-123"]);
    expect(n.rows[0].n).toBe(1);
  });

  it("the same insertId from 10 concurrent writers yields 1 row", async () => {
    const event = {
      insertId: "concurrent-1",
      type: "toolUsed",
      occurredAt: "2026-08-12T17:00:00.000Z",
      payload: {},
    };
    const results = await Promise.all(Array.from({ length: 10 }, () => events.ingest(event)));
    expect(results.filter((deduped) => !deduped)).toHaveLength(1); // exactly one winner
    const n = await pool.query("select count(*)::int as n from events where insert_id = $1", ["concurrent-1"]);
    expect(n.rows[0].n).toBe(1);
  });

  it("a simulated hook payload produces exactly the expected reduced row", async () => {
    const result = await events.ingestHook({
      hook_event_name: "PostToolUse",
      session_id: "sess-hook",
      prompt_id: "p1",
      tool_use_id: "toolu_hook_1",
      tool_name: "Edit",
      cwd: "/Users/demo/Projects/e2e",
      permission_mode: "default",
      timestamp: "2026-08-12T17:05:00.000Z",
      tool_input: { file_path: "/secret/path.ts", content: "SECRET" },
      tool_output: "ok",
    });
    expect(result).toEqual({ stored: true, recognized: true });

    const row = await pool.query("select type, payload from events where insert_id = $1", ["toolu_hook_1"]);
    expect(row.rows[0].type).toBe("hook.postToolUse");
    expect(row.rows[0].payload).toMatchObject({ tool_name: "Edit", session_id: "sess-hook" });
    expect(JSON.stringify(row.rows[0].payload)).not.toContain("SECRET");
    expect(JSON.stringify(row.rows[0].payload)).not.toContain("/secret/path.ts");
  });

  it("redelivered hooks dedupe on the derived key", async () => {
    const payload = {
      hook_event_name: "Stop" as const,
      session_id: "sess-hook",
      prompt_id: "p2",
      stop_reason: "end_turn",
      timestamp: "2026-08-12T17:06:00.000Z",
    };
    expect((await events.ingestHook(payload)).stored).toBe(true);
    expect((await events.ingestHook(payload)).stored).toBe(false);
  });

  it("an unrecognized-but-JSON hook body is counted, not stored, and never throws", async () => {
    const result = await events.ingestHook({ something: "else" });
    expect(result).toEqual({ stored: false, recognized: false });
  });
});
