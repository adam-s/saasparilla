// Shutdown ordering: a sweep that is running when the process goes down must
// not be left in the failed set.
//
// This is not hypothetical. Four `Cannot use a pool after calling end on the
// pool` jobs were sitting in the dev queue the first time the obs dashboard
// rendered — the queues panel went red and named them. The budget
// queues.failed.max = 0 and the demo-script acceptance ("every BullMQ failed
// queue is empty") both depend on this, so it gets a test.
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { getQueueToken } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { INGEST_QUEUE } from "../src/ingest/ingest.module.ts";
import { bootTestApp, redisUrl } from "./support.ts";

const DATABASE = "saasparilla_shutdown_test";
const REDIS_DB = 12;

let projectsDir: string;

/** Enough sessions that a sweep is still running a few milliseconds later. */
function writeFixtures(root: string, sessions: number): void {
  const dir = join(root, "-Users-demo-Projects-shutdown");
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < sessions; i++) {
    const sessionId = `1111${String(i).padStart(4, "0")}-2222-3333-4444-555555555555`;
    const lines = [
      { type: "ai-title", aiTitle: "shutdown fixture", sessionId },
      {
        type: "user",
        uuid: `u${i}`,
        timestamp: "2026-05-01T10:00:00.000Z",
        sessionId,
        message: { role: "user", content: [{ type: "text", text: "hello" }] },
      },
      {
        type: "assistant",
        uuid: `a${i}`,
        timestamp: "2026-05-01T10:00:05.000Z",
        sessionId,
        message: {
          role: "assistant",
          model: "claude-opus-4-20250514",
          usage: { input_tokens: 10, output_tokens: 20 },
          content: [{ type: "text", text: "hi" }],
        },
      },
    ];
    writeFileSync(join(dir, `${sessionId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n"));
  }
}

beforeAll(() => {
  projectsDir = mkdtempSync(join(tmpdir(), "saas-shutdown-"));
  // Big enough that the first sweep is still running when we look: with 40
  // sessions it finished before the first poll and the test caught nothing.
  writeFixtures(projectsDir, 400);
});

describe("closing the app while a sweep is in flight", () => {
  it("leaves no failed jobs behind", async () => {
    const { app } = await bootTestApp({
      database: DATABASE,
      redisDb: REDIS_DB,
      env: {
        INGEST_ENABLED: "true",
        CLAUDE_PROJECTS_DIR: projectsDir,
        // no scheduler churn: this test adds the one job it cares about
        INGEST_INTERVAL_MS: "3600000",
      },
    });
    const queue = app.get<Queue>(getQueueToken(INGEST_QUEUE));

    // Wait until the worker has actually picked a job up — closing before that
    // would prove nothing, since there would be no in-flight query to break.
    const deadline = Date.now() + 20_000;
    let active = 0;
    while (Date.now() < deadline && active === 0) {
      active = await queue.getActiveCount();
      if (active === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(active, "no sweep ever became active — the test would be vacuous").toBeGreaterThan(0);

    // Closed mid-sweep on purpose. How much of the import landed is not the
    // point (an interrupted sweep re-runs next tick — the watermark makes that
    // safe); what must not happen is a job left in `failed`.
    await app.close();

    // The app's own queue connection went down with it, so the inspection uses
    // a fresh one — reusing the closed client is how the first draft of this
    // test failed for a reason that had nothing to do with the defect.
    const url = new URL(redisUrl(REDIS_DB));
    const inspector = new Queue(INGEST_QUEUE, {
      connection: {
        host: url.hostname,
        port: Number(url.port === "" ? 6379 : url.port),
        db: Number(url.pathname.slice(1) || 0),
        maxRetriesPerRequest: null,
      },
    });
    try {
      const counts = await inspector.getJobCounts("failed");
      const failed = await inspector.getFailed();
      expect(
        counts["failed"] ?? 0,
        failed.map((job) => job.failedReason).join("; "),
      ).toBe(0);
    } finally {
      await inspector.close();
    }
  }, 60_000);
});
