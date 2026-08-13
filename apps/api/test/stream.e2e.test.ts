// GET /stream over real HTTP: the SSE invalidation plane. What must be true:
// a client hears the CURRENT watermark version on connect, hears a NEW version
// within a poll interval of the row stepping, does not hear unchanged polls,
// and the cap turns away client N+1 with a 503 instead of accreting sockets.
//
// The version is stepped with the SAME SQL the scanner runs (version+1 on
// ingest_watermark) rather than through a service method — the stream watches
// the row, so the test drives the row.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import type { Pool } from "pg";
import { bootTestApp } from "./support.ts";

const POLL_MS = 50;

let app: INestApplication;
let pool: Pool;
let baseUrl: string;

/** Reads one SSE connection, resolving each parsed `message` frame's data in
 *  order. Hand-rolled on fetch because EventSource does not exist in Node's
 *  test environment and a dependency for 30 lines would be its own risk. */
async function collectFrames(
  url: string,
  wanted: number,
  timeoutMs = 4_000,
): Promise<{ frames: { watermarkVersion: number }[]; status: number; close: () => void }> {
  const controller = new AbortController();
  const res = await fetch(url, {
    headers: { accept: "text/event-stream" },
    signal: controller.signal,
  });
  const close = (): void => controller.abort();
  if (res.status !== 200 || res.body === null) return { frames: [], status: res.status, close };

  const frames: { watermarkVersion: number }[] = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;

  while (frames.length < wanted && Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), deadline - Date.now())),
    ]);
    if (chunk === null || chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    // SSE frames end with a blank line. Named frames (`event: hb`) are
    // keepalives, not data — skip them the way EventSource.onmessage would.
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      if (/^event:\s*(?!message\b)/m.test(raw)) continue;
      const data = raw
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("\n");
      if (data !== "") frames.push(JSON.parse(data) as { watermarkVersion: number });
    }
  }
  return { frames, status: res.status, close };
}

async function currentVersion(): Promise<number> {
  const res = await pool.query<{ version: string }>(
    "select version from ingest_watermark where id = 1",
  );
  return Number(res.rows[0]?.version);
}

async function stepVersion(): Promise<void> {
  await pool.query("update ingest_watermark set version = version + 1 where id = 1");
}

beforeAll(async () => {
  const boot = await bootTestApp({
    database: "saasparilla_stream_test",
    redisDb: 12, // free slot below 13 (metrics); grep redisDb before reusing
    env: {
      STREAM_POLL_MS: String(POLL_MS),
      SSE_MAX_CLIENTS: "2",
      RATE_LIMIT_PER_MIN: "10000",
    },
  });
  app = boot.app;
  pool = boot.pool;
  // bootTestApp already listens on an ephemeral port; SSE needs a real socket
  // (supertest buffers the whole response, which a stream never ends).
  const address = app.getHttpServer().address() as { port: number };
  baseUrl = `http://127.0.0.1:${address.port}`;
}, 60_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe("GET /stream", () => {
  it("greets a client with the current watermark version", async () => {
    const before = await currentVersion();
    const { frames, status, close } = await collectFrames(`${baseUrl}/stream`, 1);
    close();
    expect(status).toBe(200);
    expect(frames[0]).toEqual({ watermarkVersion: before });
  });

  it("pushes a new version within a poll interval of the row stepping", async () => {
    const before = await currentVersion();
    const listening = collectFrames(`${baseUrl}/stream`, 2);
    // Step AFTER the greeting has something to differ from; the poller's
    // cadence (50ms here) is what carries it to the client.
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 2));
    await stepVersion();
    const { frames, close } = await listening;
    close();
    expect(frames.map((f) => f.watermarkVersion)).toEqual([before, before + 1]);
  });

  it("stays silent while the version does not change", async () => {
    // Ask for two frames but give it only unchanged polls: the greeting must
    // be the ONLY data frame. A stream that repeats the version every poll
    // would make every dashboard refetch every 2 seconds forever.
    const { frames, close } = await collectFrames(`${baseUrl}/stream`, 2, POLL_MS * 10);
    close();
    expect(frames).toHaveLength(1);
  });

  it("turns away the client past SSE_MAX_CLIENTS with a 503", async () => {
    const first = await collectFrames(`${baseUrl}/stream`, 1);
    const second = await collectFrames(`${baseUrl}/stream`, 1);
    try {
      const res = await fetch(`${baseUrl}/stream`, { headers: { accept: "text/event-stream" } });
      expect(res.status).toBe(503);
      // 03-api.md's ErrorCode union is frozen, so saturation reuses INTERNAL
      // with an explicit 503 and says which cap it hit in `details`.
      const body = (await res.json()) as {
        error: { code: string; message: string; details?: { maxClients: number } };
      };
      expect(body.error.code).toBe("INTERNAL");
      expect(body.error.details?.maxClients).toBe(2);
      expect(body.error.message).toMatch(/capacity/);
    } finally {
      first.close();
      second.close();
    }
  });

  it("frees a slot when a client disconnects", async () => {
    const first = await collectFrames(`${baseUrl}/stream`, 1);
    const second = await collectFrames(`${baseUrl}/stream`, 1);
    first.close();
    second.close();
    // The server notices an aborted SSE socket asynchronously; poll until the
    // slot frees rather than trusting a single timing.
    let status = 503;
    for (let i = 0; i < 40 && status === 503; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const probe = await collectFrames(`${baseUrl}/stream`, 1);
      status = probe.status;
      probe.close();
    }
    expect(status).toBe(200);
  });
});
