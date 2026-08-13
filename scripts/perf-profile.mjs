#!/usr/bin/env node
// perf-profile — REPORT layer (observability.md §4). CDP profile of the
// dashboard at several data scales: ScriptDuration, LayoutCount,
// RecalcStyleCount, DOM nodes, and the top hot functions from a CPU profile.
// Labelled artifacts → .perf/<label>/profile.json; never gates.
//
// Scale is controlled with the range picker (24h → 90d), which multiplies the
// rows the dashboard renders WITHOUT reseeding — the honest scale knob the
// app itself exposes. Run against `vite preview` (production assets), same
// rule as ui-spec: dev-bundle numbers are ~4× off and prove nothing.
//
// Usage: node scripts/perf-profile.mjs [--label profile] [--web http://localhost:4173]
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { parseArgs, ROOT } from "./lib/obs.mjs";

const args = parseArgs();
const LABEL = args.get("label") ?? "profile";
const WEB = args.get("web") ?? "http://localhost:4173";

const RANGES = ["24h", "7d", "30d", "90d"];

const outDir = join(ROOT, ".perf", LABEL);
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const results = [];

for (const range of RANGES) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.start");

  await page.goto(`${WEB}/?range=${range}`, { waitUntil: "networkidle" }).catch(() => {});
  await page
    .waitForFunction(() => document.querySelectorAll('[data-slot="panel-skeleton"]').length === 0, {
      timeout: 20_000,
    })
    .catch(() => {});
  await page.waitForTimeout(300);

  const { profile } = await cdp.send("Profiler.stop");
  const metrics = (await cdp.send("Performance.getMetrics")).metrics;
  const metric = (name) => metrics.find((m) => m.name === name)?.value ?? null;

  // Top hot functions by self time: hit counts × sampling interval, own frames
  // only — inclusive time would blame every parent up to the root.
  const intervalMicros = profile.samples?.length
    ? (profile.endTime - profile.startTime) / profile.samples.length
    : 0;
  const hot = (profile.nodes ?? [])
    .filter((node) => (node.hitCount ?? 0) > 0)
    .map((node) => ({
      fn: node.callFrame.functionName || "(anonymous)",
      url: node.callFrame.url.split("/").pop() || "",
      selfMs: Number((((node.hitCount ?? 0) * intervalMicros) / 1000).toFixed(2)),
    }))
    .sort((a, b) => b.selfMs - a.selfMs)
    .slice(0, 10);

  const row = {
    range,
    scriptDurationMs: metric("ScriptDuration") === null ? null : Number((metric("ScriptDuration") * 1000).toFixed(1)),
    layoutCount: metric("LayoutCount"),
    recalcStyleCount: metric("RecalcStyleCount"),
    domNodes: metric("Nodes"),
    jsHeapUsedMb: metric("JSHeapUsedSize") === null ? null : Number((metric("JSHeapUsedSize") / 1048576).toFixed(1)),
    hotFunctions: hot,
  };
  results.push(row);
  console.log(
    `${range.padEnd(4)} script ${row.scriptDurationMs} ms · layouts ${row.layoutCount} · ` +
      `recalcs ${row.recalcStyleCount} · nodes ${row.domNodes} · heap ${row.jsHeapUsedMb} MB`
  );
  await page.close();
}

await browser.close();
const artifactPath = join(outDir, "profile.json");
await writeFile(
  artifactPath,
  `${JSON.stringify({ label: LABEL, web: WEB, takenAt: new Date().toISOString(), results }, null, 2)}\n`
);
console.log(`\nwrote ${artifactPath}`);
console.log("report-only: diff two labels; the asserted DOM-scaling budget lives in ui-spec.mjs.");
