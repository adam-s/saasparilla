// /metrics e2e: the scrape endpoint the whole obs stack integrates through.
//
// Everything here asserts DELTAS. The prom-client registry is a process
// singleton (registry.ts explains why), so absolute counter values would
// depend on what else ran first in this worker.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { Pool } from "pg";
import { RateLimitStore } from "../src/common/rate-limit.guard.ts";
import { liveApiMetrics } from "../src/common/metrics/catalog.ts";
import { clearNewestIngestedMtime, setNewestIngestedMtime } from "../src/common/metrics/registry.ts";
import { bootTestApp } from "./support.ts";

let app: INestApplication;
let pool: Pool;

beforeAll(async () => {
  const booted = await bootTestApp({ database: "saasparilla_metrics_test", redisDb: 13 });
  app = booted.app;
  pool = booted.pool;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const http = (): request.Agent => request(app.getHttpServer());

interface Sample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

/** Minimal exposition-format parser — enough for `name{a="b",...} value`. */
function parse(text: string): Sample[] {
  const samples: Sample[] = [];
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const match = /^([a-zA-Z_:][\w:]*)(\{(.*)\})?\s+(-?[\d.eE+]+|NaN|\+Inf|-Inf)$/.exec(line);
    if (match === null) continue;
    const labels: Record<string, string> = {};
    for (const pair of match[3]?.match(/(\w+)="((?:[^"\\]|\\.)*)"/g) ?? []) {
      const kv = /(\w+)="((?:[^"\\]|\\.)*)"/.exec(pair)!;
      labels[kv[1]!] = kv[2]!.replace(/\\"/g, '"');
    }
    samples.push({ name: match[1]!, labels, value: Number(match[4]) });
  }
  return samples;
}

async function scrape(): Promise<{ text: string; samples: Sample[] }> {
  const res = await http().get("/metrics");
  expect(res.status).toBe(200);
  return { text: res.text, samples: parse(res.text) };
}

const sum = (samples: Sample[], name: string, labels: Record<string, string> = {}): number =>
  samples
    .filter((s) => s.name === name)
    .filter((s) => Object.entries(labels).every(([k, v]) => s.labels[k] === v))
    .reduce((total, s) => total + s.value, 0);

describe("GET /metrics", () => {
  it("serves the prom-client exposition format", async () => {
    const res = await http().get("/metrics");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/plain");
    expect(res.headers["content-type"]).toContain("version=0.0.4");
  });

  it("exposes every metric the catalog marks live for this process", async () => {
    const { text } = await scrape();
    for (const entry of liveApiMetrics())
      expect(text, `${entry.name} missing from /metrics`).toContain(
        `# TYPE ${entry.name} ${entry.type}`,
      );
  });

  it("exposes every ALIAS too — a dashboard may watch the sibling series", async () => {
    // A budget or panel querying an alias breaks exactly as badly as one
    // querying a missing metric, and more quietly: the row reads "no data"
    // and drops out of the board's "N of M passing" denominator rather than
    // going red. node.eventloop_lag.p99_ms is asserted from one of these.
    const { text } = await scrape();
    const aliases = liveApiMetrics().flatMap((entry) => entry.alias ?? []);
    expect(aliases.length, "no aliases to check — this test would be vacuous").toBeGreaterThan(0);
    for (const alias of aliases)
      expect(text, `alias ${alias} missing from /metrics`).toContain(`# TYPE ${alias} `);
  });

  it("is not rate limited — a 15 s scrape must never be throttled", async () => {
    for (let i = 0; i < 10; i++) expect((await http().get("/metrics")).status).toBe(200);
  });
});

describe("route labels", () => {
  it("uses the route TEMPLATE, never the raw URL", async () => {
    const id = "11111111-2222-3333-4444-555555555555";
    await http().get(`/sessions/${id}`);
    const { samples } = await scrape();
    const routes = new Set(
      samples.filter((s) => s.name === "http_requests_total").map((s) => s.labels["route"]!),
    );
    expect(routes).toContain("/sessions/:id");
    expect([...routes].some((r) => r.includes(id))).toBe(false);
  });

  it("keeps the route label under 30 distinct values under a 404 flood", async () => {
    for (let i = 0; i < 60; i++) await http().get(`/no-such-route-${i}`);
    const { samples } = await scrape();
    const routes = new Set(
      samples.filter((s) => s.name === "http_requests_total").map((s) => s.labels["route"]!),
    );
    expect(routes.size).toBeLessThan(30);
    expect(routes).toContain("unmatched");
  });

  it("counts a request even when a guard rejects it before the handler", async () => {
    const before = (await scrape()).samples;
    await http().post("/query").set("Content-Type", "text/plain").send("nope");
    const after = (await scrape()).samples;
    expect(
      sum(after, "http_requests_total", { status: "415" }) -
        sum(before, "http_requests_total", { status: "415" }),
    ).toBe(1);
  });
});

describe("counters wired to real behaviour", () => {
  it("counts events received and deduped by type", async () => {
    const body = {
      insertId: "metrics-dedup-1",
      type: "toolUsed",
      occurredAt: "2026-08-12T17:00:00Z",
      payload: {},
    };
    const before = (await scrape()).samples;
    await http().post("/events").send(body);
    await http().post("/events").send(body);
    const after = (await scrape()).samples;

    const label = { type: "toolUsed" };
    expect(
      sum(after, "events_received_total", label) - sum(before, "events_received_total", label),
    ).toBe(2);
    expect(
      sum(after, "events_deduped_total", label) - sum(before, "events_deduped_total", label),
    ).toBe(1);
  });

  it("counts cache hits per tier — an LRU hit records no Redis outcome", async () => {
    const query = {
      metrics: ["sessions.count"],
      timeDimension: { granularity: null, start: "2026-05-01", end: "2026-05-31" },
    };
    // asserted, not fired-and-forgotten: a 400 here would leave every delta at
    // zero and the whole test would pass by doing nothing
    expect((await http().post("/query").send(query)).status).toBe(200); // miss
    const before = (await scrape()).samples;
    expect((await http().post("/query").send(query)).status).toBe(200); // LRU hit
    const after = (await scrape()).samples;

    const delta = (name: string, tier: string): number =>
      sum(after, name, { tier }) - sum(before, name, { tier });
    expect(delta("query_cache_hits_total", "lru")).toBe(1);
    expect(delta("query_cache_hits_total", "redis")).toBe(0);
    expect(delta("query_cache_misses_total", "lru")).toBe(0);
  });

  it("counts 429s", async () => {
    // Tightening the live store beats booting with a low RATE_LIMIT_PER_MIN:
    // the window is keyed by (limit, client), so the new limit starts with a
    // fresh allowance instead of inheriting what the tests above spent.
    const store = app.get(RateLimitStore);
    const original = store.limit;
    store.limit = 3;
    try {
      const before = (await scrape()).samples;
      let limited = 0;
      for (let i = 0; i < 8; i++) {
        const res = await http()
          .post("/events")
          .send({
            insertId: `metrics-429-${i}`,
            type: "toolUsed",
            occurredAt: "2026-08-12T17:00:00Z",
            payload: {},
          });
        if (res.status === 429) limited++;
      }
      const after = (await scrape()).samples;
      expect(limited).toBe(5);
      expect(sum(after, "rate_limited_total") - sum(before, "rate_limited_total")).toBe(limited);
    } finally {
      store.limit = original;
    }
  });
});

describe("scrape-time gauges", () => {
  it("samples the live pg pool", async () => {
    const { samples } = await scrape();
    expect(sum(samples, "pg_pool_total")).toBeGreaterThan(0);
    expect(samples.some((s) => s.name === "pg_pool_waiting")).toBe(true);
  });

  it("samples BullMQ depths labelled by queue", async () => {
    const { samples } = await scrape();
    const failed = samples.filter((s) => s.name === "bullmq_jobs_failed");
    expect(failed.map((s) => s.labels["queue"])).toContain("ingest");
  });

  it("emits NO ingest_lag_seconds sample until something has been ingested", async () => {
    clearNewestIngestedMtime();
    const { text, samples } = await scrape();
    // the metric is declared (Prometheus sees the family) but has no value:
    // "nothing ingested yet" must not read as "lag is zero"
    expect(text).toContain("# TYPE ingest_lag_seconds gauge");
    expect(samples.some((s) => s.name === "ingest_lag_seconds")).toBe(false);

    setNewestIngestedMtime(Date.now() - 42_000);
    const lag = sum((await scrape()).samples, "ingest_lag_seconds");
    expect(lag).toBeGreaterThanOrEqual(42);
    expect(lag).toBeLessThan(60);
  });
});
