#!/usr/bin/env node
// snapshot — REPORT layer (observability.md §4). Playwright screenshots of
// both apps in their reachable states × (narrow, wide) → .snapshots/<label>/
// plus a summary JSON. Never gates; the value is a labelled before/after pair
// when a change touches layout ("--label baseline", "--label after-fix").
//
// States come from what the running stack actually has (the seeded DB and live
// Prometheus), not from fixtures injected here — a screenshot of a mocked app
// would document the mock.
//
// Usage: node scripts/snapshot.mjs [--label snap] [--web http://localhost:4173]
//                                  [--obs http://localhost:5174] [--api http://localhost:3001]
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { parseArgs, ROOT } from "./lib/obs.mjs";

const args = parseArgs();
const LABEL = args.get("label") ?? "snap";
const WEB = args.get("web") ?? "http://localhost:4173";
const OBS = args.get("obs") ?? "http://localhost:5174";
const API = args.get("api") ?? "http://localhost:3001";

const VIEWPORTS = [
  { name: "narrow", width: 480, height: 900 },
  { name: "wide", width: 1440, height: 900 },
];

const outDir = join(ROOT, ".snapshots", LABEL);
await mkdir(outDir, { recursive: true });

async function reachable(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function firstIds() {
  try {
    const projects = await (await fetch(`${API}/metadata/projects`)).json();
    const sessions = await (await fetch(`${API}/sessions?limit=1`)).json();
    const walk = (nodes) => {
      for (const node of nodes ?? []) {
        if ((node.children ?? []).length === 0) return node.id;
        const found = walk(node.children);
        if (found) return found;
      }
      return null;
    };
    return { projectId: walk(projects.tree), sessionId: sessions.sessions?.[0]?.id ?? null };
  } catch {
    return { projectId: null, sessionId: null };
  }
}

const { projectId, sessionId } = await firstIds();

/** Every page a demo walks through; obs-admin is one page by design. */
const targets = [
  { app: "web", name: "overview", url: `${WEB}/` },
  { app: "web", name: "sessions", url: `${WEB}/sessions` },
  projectId && { app: "web", name: "project", url: `${WEB}/p/${encodeURIComponent(projectId)}` },
  sessionId && { app: "web", name: "session", url: `${WEB}/s/${sessionId}` },
  { app: "web", name: "not-found", url: `${WEB}/nope` },
  { app: "obs-admin", name: "dashboard", url: `${OBS}/` },
].filter(Boolean);

const summary = { label: LABEL, takenAt: new Date().toISOString(), shots: [], skipped: [] };
const browser = await chromium.launch();

for (const target of targets) {
  const origin = new URL(target.url).origin;
  if (!(await reachable(origin))) {
    summary.skipped.push({ ...target, reason: `${origin} not reachable` });
    console.log(`skip  ${target.app}/${target.name} — ${origin} not reachable`);
    continue;
  }
  for (const viewport of VIEWPORTS) {
    const page = await browser.newPage({
      viewport: { width: viewport.width, height: viewport.height },
    });
    await page.goto(target.url, { waitUntil: "networkidle" }).catch(() => {});
    // let skeletons resolve; a snapshot mid-skeleton documents nothing
    await page
      .waitForFunction(() => document.querySelectorAll('[data-slot="panel-skeleton"]').length === 0, {
        timeout: 15_000,
      })
      .catch(() => {});
    await page.waitForTimeout(500);
    const file = `${target.app}-${target.name}-${viewport.name}.png`;
    await page.screenshot({ path: join(outDir, file), fullPage: true });
    summary.shots.push({ ...target, viewport: viewport.name, file });
    console.log(`shot  ${file}`);
    await page.close();
  }
}

await browser.close();
await writeFile(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
console.log(
  `\n${summary.shots.length} screenshots (${summary.skipped.length} skipped) → ${outDir}`
);
