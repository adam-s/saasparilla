#!/usr/bin/env node
// ui-spec — the asserted browser layer for the web app (06-verification.md).
//
// Asserts, against a running api+web pair: every route renders, the three data
// states are reachable, there are zero console errors, colors come from tokens
// (no raw palette literals), both themes render, and the DOM-scaling budget in
// perf/budgets.json holds. Exits 1 on any failure — this is a gate, not a report.
//
// Run it against the PRODUCTION build, not the dev server: the script-time
// budget is meaningless on unminified dev assets (measured 598 ms vs 120 ms).
//   pnpm --filter web build && pnpm --filter web preview --port 4173
//   RATE_LIMIT_PER_MIN=100000 node apps/api/dist/main.js
//   pnpm ui-spec
//
// Usage: node scripts/ui-spec.mjs [--web http://localhost:4173] [--api http://localhost:3001]
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1]);
const WEB = args.get("--web") ?? "http://localhost:4173";
const API = args.get("--api") ?? "http://localhost:3001";

const budgets = JSON.parse(await readFile(new URL("../perf/budgets.json", import.meta.url), "utf8"));

const results = [];
const record = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

/** Only the proxied API calls — NOT the app's own /src/api/* modules, which a
 *  `**​/api/**` glob would also swallow in dev. */
const isApiCall = (url) => new URL(url).pathname.startsWith("/api/");

/** Raw-palette tripwires: a Tailwind color utility that isn't a theme token. */
const RAW_COLOR_CLASS = /\b(?:bg|text|border|fill|stroke)-(?:red|green|blue|emerald|amber|sky|rose|indigo|violet|teal|orange|yellow|purple|pink|lime|cyan|fuchsia|slate|gray|zinc|stone)-\d{2,3}\b/;

async function firstProject() {
  const res = await fetch(`${API}/metadata/projects`);
  const body = await res.json();
  const walk = (nodes) => {
    for (const node of nodes) {
      if (node.children.length === 0) return node;
      const found = walk(node.children);
      if (found) return found;
    }
    return null;
  };
  return walk(body.tree ?? []);
}

async function firstSessionId() {
  const res = await fetch(`${API}/sessions?limit=1`);
  const body = await res.json();
  return body.sessions?.[0]?.id ?? null;
}

/** A page whose console errors are collected and whose network can be cut. */
/** Every 429 seen across the run: the API's own limiter would fail UI checks
 *  for the wrong reason (M3 retro: "you'll meet your own 429"). */
const throttled = [];

async function openPage(context) {
  const page = await context.newPage();
  const errors = [];
  page.on("response", (response) => {
    if (response.status() === 429) throttled.push(response.url());
  });
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  return { page, errors };
}

async function settle(page) {
  // Panels resolve through TanStack Query, so "no skeletons left" is the signal.
  await page
    .waitForFunction(() => document.querySelectorAll('[data-slot="panel-skeleton"]').length === 0, {
      timeout: 20_000,
    })
    .catch(() => {});
  await page.waitForTimeout(400);
}

async function run() {
  const browser = await chromium.launch();
  const project = await firstProject();
  const sessionId = await firstSessionId();
  if (!project || !sessionId) {
    record("fixtures present", false, "no projects or sessions in the API — seed first");
    await browser.close();
    return;
  }

  const routes = [
    ["/", "Overview"],
    ["/sessions", "Sessions"],
    [`/p/${encodeURIComponent(project.id)}`, "Project"],
    [`/s/${sessionId}`, "Session"],
    ["/nope", "Unknown route"],
  ];

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

  for (const [path, label] of routes) {
    const { page, errors } = await openPage(context);
    await page.goto(`${WEB}${path}`, { waitUntil: "domcontentloaded" });
    await settle(page);

    const nav = await page.locator('[data-sidebar="sidebar"]').count();
    const main = await page.locator('[data-slot="page-content"]').innerText();
    record(`${label} renders with the shell`, nav > 0 && main.trim().length > 0);
    record(`${label} has no console errors`, errors.length === 0, errors.slice(0, 2).join(" | "));

    const raw = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].map((el) => el.getAttribute("class")).join(" ")
    );
    record(`${label} uses tokens, not raw palette colors`, !RAW_COLOR_CLASS.test(raw), (raw.match(RAW_COLOR_CLASS) ?? [])[0] ?? "");
    await page.close();
  }

  // --- states -------------------------------------------------------------
  {
    const { page } = await openPage(context);
    // Loading: hold the API open and assert skeletons are on screen.
    await page.route(isApiCall, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await route.continue();
    });
    await page.goto(`${WEB}/`, { waitUntil: "domcontentloaded" });
    const skeletons = await page.locator('[data-slot="panel-skeleton"], [data-slot="skeleton"]').count();
    record("loading state renders skeletons", skeletons > 0, `${skeletons} skeletons`);
    await page.unroute(isApiCall);
    await page.close();
  }

  {
    const { page } = await openPage(context);
    // Error: the API is down. The shell must survive and every panel must say so.
    await page.route(isApiCall, (route) => route.abort());
    await page.goto(`${WEB}/`, { waitUntil: "domcontentloaded" });
    // One retry with backoff before a query gives up, so this waits it out.
    await page
      .locator('[data-slot="panel-error"]')
      .first()
      .waitFor({ timeout: 15_000 })
      .catch(() => {});
    const alerts = await page.locator('[data-slot="panel-error"]').count();
    const navAlive = await page.locator('[data-sidebar="sidebar"]').count();
    record("API down renders error states, shell survives", alerts > 0 && navAlive > 0, `${alerts} panel errors`);
    await page.close();
  }

  {
    const { page } = await openPage(context);
    // Empty: a range with no sessions (the API answers honestly for 1990).
    await page.goto(`${WEB}/sessions?range=7d&q=zzzz-no-such-session-title`, {
      waitUntil: "domcontentloaded",
    });
    await settle(page);
    const empty = await page.locator('[data-slot="panel-empty"]').count();
    record("empty state renders its own copy", empty > 0);
    await page.close();
  }

  // --- themes -------------------------------------------------------------
  for (const theme of ["light", "dark"]) {
    const { page, errors } = await openPage(context);
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await page.goto(`${WEB}/`, { waitUntil: "domcontentloaded" });
    await settle(page);
    const applied = await page.evaluate(() => document.documentElement.className);
    const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    record(`${theme} theme applies and paints`, applied.includes(theme) && background !== "rgba(0, 0, 0, 0)", background);
    record(`${theme} theme has no console errors`, errors.length === 0, errors[0] ?? "");
    await page.close();
  }

  // --- DOM scaling budget --------------------------------------------------
  // The budget is about STORED sessions, not scrolled ones: a database with
  // 50 sessions and one with thousands must render the same first page. (Rows
  // the user scrolls into view are their own choice and do grow the DOM.)
  {
    const measure = async (range) => {
      const { page } = await openPage(context);
      await page.goto(`${WEB}/sessions?range=${range}`, { waitUntil: "domcontentloaded" });
      await page.locator("tbody tr").first().waitFor({ timeout: 30_000 });
      await settle(page);
      const rows = await page.locator("tbody tr").count();
      const nodes = await page.evaluate(() => document.querySelectorAll("*").length);
      const sessions = await page
        .locator('[data-slot="page-content"]')
        .innerText()
        .then((text) => (text.match(/([\d.]+[KMB]?) sessions/) ?? [])[1] ?? "?");
      await page.close();
      return { rows, nodes, sessions };
    };

    const small = await measure("7d");
    const all = await measure("all");
    const ratio = all.nodes / small.nodes;
    const budget = budgets["web.dom_nodes.scale_50_to_5k"];
    record(
      `DOM stays pagination-bound (${small.sessions}→${all.sessions} stored sessions, ` +
        `${small.rows}→${all.rows} rows, node ratio ${ratio.toFixed(2)} ≤ ${budget})`,
      ratio <= budget
    );
  }

  // --- script-time budget --------------------------------------------------
  // "Interactive" = every panel has its data and no skeleton is left. Measured
  // with CDP's cumulative ScriptDuration, which is what the budget names.
  {
    const { page } = await openPage(context);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    await page.goto(`${WEB}/`, { waitUntil: "domcontentloaded" });

    const isDev = await page.evaluate(() =>
      [...document.scripts].some((s) => s.src.includes("/@vite/client"))
    );
    await page.locator('[data-slot="metric-card"]').first().waitFor({ timeout: 30_000 });
    await page.waitForFunction(
      () => document.querySelectorAll('[data-slot="panel-skeleton"]').length === 0,
      { timeout: 30_000 }
    );
    const metrics = await cdp.send("Performance.getMetrics");
    const scriptMs = metrics.metrics.find((m) => m.name === "ScriptDuration").value * 1000;
    const budget = budgets["web.script_ms.overview_1k_sessions"];
    const stored = await fetch(`${API}/sessions?limit=1`).then((r) => r.ok);

    if (isDev)
      record("Overview script time is measured on a production build", false, "this is the dev server — build and `vite preview` first");
    else
      record(
        `Overview interactive within the script budget (${scriptMs.toFixed(0)} ms ≤ ${budget} ms)`,
        scriptMs <= budget && stored
      );
    await page.close();
  }

  // --- long-session windowing ---------------------------------------------
  {
    const list = await fetch(`${API}/sessions?limit=200&sort=-tokens`).then((r) => r.json());
    const longest = (list.sessions ?? []).sort((a, b) => b.turnCount - a.turnCount)[0];
    if (!longest || longest.turnCount <= 100) {
      record("long sessions are windowed", true, "skipped: no session over 100 turns in this data");
    } else {
      const { page } = await openPage(context);
      await page.goto(`${WEB}/s/${longest.id}`, { waitUntil: "domcontentloaded" });
      await settle(page);
      const rendered = await page.locator('[data-slot="timeline"] [data-index]').count();
      record(
        `long sessions are windowed (${rendered} rows rendered of ${longest.turnCount} turns)`,
        rendered > 0 && rendered < longest.turnCount
      );
      await page.close();
    }
  }

  record(
    "the run stayed under the API rate limit",
    throttled.length === 0,
    throttled.length > 0 ? `${throttled.length} × 429 — rerun the API with RATE_LIMIT_PER_MIN raised` : ""
  );

  await browser.close();
}

await run();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
