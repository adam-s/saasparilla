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
//   RATE_LIMIT_PER_MIN=10000000 node apps/api/dist/main.js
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

const SKELETONS = '[data-slot="panel-skeleton"], [data-slot="skeleton"]';

/** @returns false when skeletons never cleared — a stuck panel, not a slow one. */
async function settle(page) {
  // Order matters: "zero skeletons" is trivially true BEFORE React mounts
  // (pass 2 proved settle() returned true in ~480ms against a hung API with 32
  // skeletons still to come). So first wait for the app shell to exist, then
  // give panels a beat to mount their skeletons, then require them gone.
  await page.locator('[data-slot="page-content"]').waitFor({ timeout: 15_000 }).catch(() => {});
  await page.locator(SKELETONS).first().waitFor({ timeout: 3_000 }).catch(() => {});
  const cleared = await page
    .waitForFunction(
      (selector) => document.querySelectorAll(selector).length === 0,
      SKELETONS,
      { timeout: 20_000 }
    )
    .then(() => true)
    .catch(() => false);
  await page.waitForTimeout(400);
  return cleared;
}

/** The panels each route must actually have rendered, by data-slot. */
const ROUTE_PANELS = {
  Overview: ["metric-card", "tokens-chart", "top-tools", "shapes-bar", "focus-heatmap"],
  Sessions: [],
  Project: ["metric-card", "tokens-chart", "top-tools", "shapes-bar", "focus-heatmap"],
  Session: ["timeline"],
  "Unknown route": [],
};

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
    const cleared = await settle(page);

    const nav = await page.locator('[data-sidebar="sidebar"]').count();
    const main = await page.locator('[data-slot="page-content"]').innerText();
    record(`${label} renders with the shell`, nav > 0 && main.trim().length > 0);

    // Headings alone are not a rendered page: name the panels that must exist,
    // and require every skeleton to have resolved. A panel stuck loading (an
    // unfilled metric slot, say) used to pass this route check.
    const missing = [];
    for (const slot of ROUTE_PANELS[label] ?? [])
      if ((await page.locator(`[data-slot="${slot}"]`).count()) === 0) missing.push(slot);
    // On a healthy stack a panel error is as wrong as a missing panel.
    const panelErrors = await page.locator('[data-slot="panel-error"]').count();
    record(
      `${label} rendered every panel it owes`,
      missing.length === 0 && cleared && panelErrors === 0,
      [
        missing.length ? `missing: ${missing.join(", ")}` : "",
        cleared ? "" : "skeletons never cleared",
        panelErrors ? `${panelErrors} panel errors on a healthy stack` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    );

    record(`${label} has no console errors`, errors.length === 0, errors.slice(0, 2).join(" | "));

    const raw = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].map((el) => el.getAttribute("class")).join(" ")
    );
    record(`${label} uses tokens, not raw palette colors`, !RAW_COLOR_CLASS.test(raw), (raw.match(RAW_COLOR_CLASS) ?? [])[0] ?? "");

    // 06-verification.md asks for COMPUTED styles: a class-name grep cannot see
    // an inline hex, a dependency's stylesheet, or a raw color in index.css.
    const rogue = await page.evaluate(() => {
      const props = ["color", "background-color", "border-top-color", "fill"];
      const seen = new Set();
      for (const el of document.querySelectorAll("*")) {
        const style = getComputedStyle(el);
        for (const prop of props) {
          const value = style.getPropertyValue(prop);
          // The theme is OKLCH throughout; anything that resolves to rgb() with
          // a non-grey, non-transparent value came from a raw literal.
          const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value);
          if (!match) continue;
          const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])];
          if (r === g && g === b) continue; // greys: browser defaults
          if (value.includes("rgba(0, 0, 0, 0)")) continue;
          seen.add(`${el.tagName.toLowerCase()} ${prop}: ${value}`);
        }
      }
      return [...seen];
    });
    record(`${label} computes every color from a theme token`, rogue.length === 0, rogue.slice(0, 3).join(" | "));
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
    // Wait for the first skeleton rather than sampling instantly: the app parses
    // and redirects to ?range= before any panel mounts.
    await page
      .locator('[data-slot="panel-skeleton"], [data-slot="skeleton"]')
      .first()
      .waitFor({ timeout: 10_000 })
      .catch(() => {});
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
    // Not "> 0": with the API down NOTHING may still be spinning, or a panel is
    // silently stuck (which is exactly how five dead panels once passed here).
    const stuck = await page
      .locator('[data-slot="panel-skeleton"], [data-slot="skeleton"]')
      .count();
    record(
      "API down renders error states, shell survives",
      alerts > 0 && navAlive > 0 && stuck === 0,
      `${alerts} panel errors, ${stuck} still loading`
    );
    await page.close();
  }

  {
    const { page } = await openPage(context);
    // Empty: a range with no sessions (the API answers honestly for 1990).
    await page.goto(`${WEB}/sessions?range=7d&q=zzzz-no-such-session-title`, {
      waitUntil: "domcontentloaded",
    });
    const settled = await settle(page);
    const empty = await page.locator('[data-slot="panel-empty"]').count();
    record("empty state renders its own copy", empty > 0 && settled, settled ? "" : "never settled");
    await page.close();
  }

  {
    const { page } = await openPage(context);
    // A catalog that answers 200 but omits a slot parks that panel's query
    // forever unless the panel treats an unresolvable slot as an error. This is
    // the same failure as an API outage, minus the outage.
    await page.route(
      (url) => new URL(url).pathname === "/api/metadata/metrics",
      async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        delete body.roles["panel.tools"];
        await route.fulfill({ json: body });
      }
    );
    await page.goto(`${WEB}/`, { waitUntil: "domcontentloaded" });
    // Settle first: healthy panels are allowed to still be fetching when the
    // error panel appears — "loading forever" is a skeleton that outlives
    // settle()'s 20s window, not one caught mid-flight.
    const settled = await settle(page);
    const stuck = settled ? 0 : await page.locator(SKELETONS).count();
    const alerts = await page.locator('[data-slot="panel-error"]').count();
    record(
      "a missing metric slot errors instead of loading forever",
      alerts > 0 && stuck === 0,
      `${alerts} panel errors, ${stuck} still loading`
    );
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
        .then((text) => (text.match(/([\d,]+) sessions/) ?? [])[1] ?? "?");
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

  // --- accessibility -------------------------------------------------------
  // 04-web-app.md §Accessibility, which nothing asserted before: real table
  // semantics, a summarizing aria-label on every chart, numbers in tabular
  // figures, and no interactive element that Tab cannot reach.
  {
    const { page } = await openPage(context);
    await page.goto(`${WEB}/sessions`, { waitUntil: "domcontentloaded" });
    await page.locator("tbody tr").first().waitFor({ timeout: 30_000 });

    const table = await page.evaluate(() => ({
      tables: document.querySelectorAll("table").length,
      headers: document.querySelectorAll("th").length,
      cells: document.querySelectorAll("td").length,
      // The figures live in the cell's own span, so measure whichever element
      // actually holds the digits.
      numericTabular: [...document.querySelectorAll("td")]
        .filter((cell) => /^[\d.,~$–%KMB\s]+$/.test(cell.textContent ?? ""))
        .every((cell) => {
          const holder = cell.firstElementChild ?? cell;
          return getComputedStyle(holder).fontVariantNumeric.includes("tabular-nums");
        }),
    }));
    record(
      `sessions table uses real table semantics (${table.headers} th, ${table.cells} td)`,
      table.tables === 1 && table.headers > 0 && table.cells > 0
    );
    record("numeric cells use tabular figures", table.numericTabular);

    // Tabbed for real rather than read off tabIndex: Radix assigns roving
    // tabindex lazily, so a static snapshot calls the range picker unreachable
    // when Tab lands on it at #16. Each of these is a control the page is
    // useless without.
    const WANTED = [
      ["nav", /^Overview$/],
      ["project tree", /Toggle /],
      ["range picker", /Last (7d|30d|90d)|All time/],
      ["theme toggle", /^Theme:/],
      ["title search", /Search session titles/],
      ["shape filter", /Filter by shape/],
      ["column sort", /^Sort by /],
      ["session link", /./],
    ];
    const focused = [];
    for (let i = 0; i < 60; i += 1) {
      await page.keyboard.press("Tab");
      focused.push(
        await page.evaluate(() => {
          const el = document.activeElement;
          return (el?.getAttribute("aria-label") ?? el?.textContent ?? el?.tagName ?? "").trim();
        })
      );
    }
    const unreached = WANTED.filter(([, re]) => !focused.some((label) => re.test(label))).map(
      ([name]) => name
    );
    const positive = await page.evaluate(
      () => [...document.querySelectorAll("[tabindex]")].filter((el) => el.tabIndex > 0).length
    );
    record(
      `every control is keyboard reachable (${new Set(focused).size} stops in 60 tabs)`,
      unreached.length === 0 && positive === 0,
      [unreached.length ? `never focused: ${unreached.join(", ")}` : "", positive ? `${positive} positive tabindex` : ""]
        .filter(Boolean)
        .join(" · ")
    );
    await page.close();
  }

  {
    const { page } = await openPage(context);
    await page.goto(`${WEB}/`, { waitUntil: "domcontentloaded" });
    await settle(page);
    const labels = await page.evaluate(() =>
      [...document.querySelectorAll('[data-slot="tokens-chart"], [data-slot="focus-heatmap"]')].map(
        (panel) => panel.querySelector("[aria-label]")?.getAttribute("aria-label") ?? ""
      )
    );
    record(
      "charts carry a label that summarizes their data",
      labels.length === 2 && labels.every((label) => /\d/.test(label) && label.length > 20),
      labels.join(" | ").slice(0, 120)
    );
    await page.close();
  }

  // --- rollup toggle -------------------------------------------------------
  // The project page's panels must agree with the API's own leaf-only rollup.
  // Nothing exercised ?rollup= before, and the mode was returning zero rows for
  // every interior node — the sidebar said 138, the dashboard said "–".
  {
    // Local dates, matching the web's range.ts ("Dates are local"). UTC here
    // drifted a day past local after 5pm PDT and compared different windows.
    const fmt = (d) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const now = new Date();
    const today = fmt(now);
    const start = fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29));
    const tree = await fetch(
      `${API}/metadata/projects?mode=leaf-only&start=${start}&end=${today}`
    ).then((r) => r.json());

    // An interior node with a small enough count that the compact format is
    // the exact number.
    let target = null;
    const walk = (nodes) => {
      for (const node of nodes) {
        if (node.children.length > 0 && node.sessions > 0 && node.sessions < 1000 && !target)
          target = node;
        walk(node.children);
      }
    };
    walk(tree.tree ?? []);

    if (!target) {
      record("leaf-only rollup agrees with the API", true, "skipped: no interior node in range");
    } else {
      const { page } = await openPage(context);
      await page.goto(`${WEB}/p/${encodeURIComponent(target.id)}?range=30d&rollup=leaf-only`, {
        waitUntil: "domcontentloaded",
      });
      const settled = await settle(page);
      const cards = settled ? await page.locator('[data-slot="metric-card"]').allInnerTexts() : [];
      const sessionsCard = cards.find((text) => text.includes("Sessions")) ?? "";
      const shown = (sessionsCard.match(/\n(\S+)\n?/g) ?? []).join(" ");
      record(
        `leaf-only rollup agrees with the API (${target.name}: tree says ${target.sessions})`,
        shown.includes(String(target.sessions)),
        `card read: ${sessionsCard.replace(/\n+/g, " ").trim()}`
      );
      await page.close();
    }
  }

  // --- slot coverage -------------------------------------------------------
  // Enumerated from the web's own SLOT map, not hand-listed: a slot added there
  // but missing from the server would otherwise show up as a panel that loads
  // forever (build-protocol.md: enumerate "every X" from the source of truth).
  {
    const source = await readFile(new URL("../apps/web/src/api/slots.ts", import.meta.url), "utf8");
    const block = source.slice(source.indexOf("export const SLOT"), source.indexOf("} as const"));
    const wanted = [...block.matchAll(/:\s*"([^"]+)"/g)].map((m) => m[1]);
    const roles = await fetch(`${API}/metadata/metrics`).then((r) => r.json());
    const missing = wanted.filter((slot) => !(slot in (roles.roles ?? {})));
    record(
      `the API fills every dashboard slot the web asks for (${wanted.length} slots)`,
      wanted.length > 0 && missing.length === 0,
      missing.join(", ")
    );
  }

  // The rendered page must name the calendar its numbers are counted in, and
  // name the SERVER's — a reader whose browser is in another zone otherwise has
  // no way to tell a quiet evening from a day boundary they are not on. Read
  // from the DOM and compared against the API rather than against a literal, so
  // the check follows the deployment instead of pinning it to UTC.
  {
    const { page } = await openPage(context);
    await page.goto(`${WEB}/`, { waitUntil: "domcontentloaded" });
    await settle(page);
    // count() first: a MISSING element must record a failure, not throw a
    // TimeoutError that aborts every check after this one.
    const node = page.locator('[data-slot="analytics-timezone"]').first();
    const shown = (await node.count()) > 0 ? await node.textContent() : null;
    const { timezone } = await fetch(`${API}/metadata/features`).then((r) => r.json());
    record(
      "the sidebar names the timezone the numbers are counted in",
      typeof timezone === "string" && timezone.length > 0 && (shown ?? "").includes(timezone),
      `rendered ${JSON.stringify(shown)} against API ${timezone}`
    );
    await page.close();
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
    // "Interactive" = every panel has its data: BOTH skeleton kinds gone (the
    // KPI cards render shadcn's [data-slot="skeleton"], not panel-skeleton).
    await page.locator('[data-slot="metric-card"]').first().waitFor({ timeout: 30_000 });
    await page.waitForFunction(
      (selector) => document.querySelectorAll(selector).length === 0,
      SKELETONS,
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
      const settled = await settle(page);
      const rendered = settled
        ? await page.locator('[data-slot="timeline"] [data-index]').count()
        : 0;
      record(
        `long sessions are windowed (${rendered} rows rendered of ${longest.turnCount} turns)`,
        rendered > 0 && rendered < longest.turnCount
      );
      await page.close();
    }
  }

  // --- sidebar under a fully expanded tree ------------------------------
  // Layout-dependent, so it lives here and not in jsdom. Every one of these
  // was RED before the fix: nesting compounded one inset per level, so at
  // depth 6 a row was 24 px wide rendering no text at all, 57 count badges
  // were clipped (one to 0 px), and expanding the tree scrolled the primary
  // nav 1,424 px above the viewport.
  {
    const { page } = await openPage(context);
    await page.goto(`${WEB}/`, { waitUntil: "domcontentloaded" });
    await settle(page);

    // Expand everything reachable; children appear as ancestors open.
    for (let round = 0; round < 8; round += 1) {
      const toggles = await page.locator('[data-slot="sidebar"] button[aria-label^="Toggle"]').all();
      let opened = 0;
      for (const toggle of toggles) {
        const state = await toggle.evaluate((el) =>
          el.closest("[data-state]")?.getAttribute("data-state")
        );
        if (state === "closed") {
          await toggle.click({ timeout: 2_000 }).catch(() => {});
          opened += 1;
        }
      }
      await page.waitForTimeout(200);
      if (opened === 0) break;
    }
    await page.waitForTimeout(400);

    const geometry = await page.evaluate(() => {
      const rail = document.querySelector('[data-slot="sidebar-container"]');
      const railBox = rail?.getBoundingClientRect() ?? { x: 0, width: 0 };
      const rows = [...document.querySelectorAll('[data-slot="sidebar"] [data-sidebar="menu-button"]')];
      const boxes = rows.map((row) => row.getBoundingClientRect());
      // A row too narrow to show anything is the failure that looked like an
      // empty sidebar with stray guide lines.
      const narrowest = Math.min(...boxes.map((b) => b.width));
      const deepest = Math.max(...boxes.map((b) => Math.round(b.x - railBox.x)));
      const clippedCounts = [...document.querySelectorAll('[data-sidebar="menu-button"] span.tabular-nums')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.textContent);
      const navOnScreen = [...document.querySelectorAll('[data-slot="sidebar"] a')]
        .filter((a) => ["Overview", "Sessions"].includes(a.textContent?.trim() ?? ""))
        .map((a) => {
          const b = a.getBoundingClientRect();
          return { text: a.textContent?.trim(), top: Math.round(b.top), bottom: Math.round(b.bottom) };
        });
      return { rows: rows.length, narrowest, deepest, clippedCounts, navOnScreen, railWidth: railBox.width };
    });

    record(
      `sidebar rows stay legible with the tree expanded (${geometry.rows} rows, narrowest ${Math.round(geometry.narrowest)} px)`,
      geometry.rows > 10 && geometry.narrowest >= 80,
      geometry.narrowest < 80 ? "a row this narrow renders no label at all" : ""
    );
    record(
      `sidebar indent stays bounded (deepest row starts ${geometry.deepest} px into a ${Math.round(geometry.railWidth)} px rail)`,
      geometry.deepest <= geometry.railWidth / 2,
      "indent must never take half the rail — labels get squeezed out"
    );
    record(
      "session counts are never clipped",
      geometry.clippedCounts.length === 0,
      geometry.clippedCounts.length > 0 ? `clipped: ${geometry.clippedCounts.join(", ")}` : ""
    );
    record(
      "primary nav stays on screen when the tree is expanded",
      geometry.navOnScreen.length === 2 &&
        geometry.navOnScreen.every((n) => n.top >= 0 && n.bottom <= 900),
      geometry.navOnScreen.map((n) => `${n.text}@${n.top}`).join(" ")
    );

    // Collapsed icon rail, still with the tree expanded underneath. The tree
    // leaked into the 66 px rail here — stray guide lines, orphan chevrons,
    // rows running past the edge — and no check above runs in this state.
    await page.locator('[data-sidebar="trigger"], [data-slot="sidebar-trigger"]').first().click();
    await page.waitForTimeout(600);
    const collapsed = await page.evaluate(() => {
      const rail = document.querySelector('[data-slot="sidebar-container"]');
      const railBox = rail?.getBoundingClientRect() ?? { x: 0, width: 0 };
      // EVERY leaf element in the rail, not just menu buttons: scoping this to
      // one class is how the footer's "Synced 23s ago" ran 9 px past the edge
      // while the check reported zero. A check named "nothing" must look at
      // everything.
      const leaves = [...(rail?.querySelectorAll("*") ?? [])].filter((el) => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && b.height > 0 && el.children.length === 0;
      });
      return {
        width: railBox.width,
        scanned: leaves.length,
        overflowing: leaves
          .filter((el) => {
            const b = el.getBoundingClientRect();
            return b.x + b.width > railBox.x + railBox.width + 1;
          })
          .map((el) => (el.textContent ?? el.tagName).trim().slice(0, 24)),
      };
    });
    record(
      `nothing spills out of the collapsed icon rail (${Math.round(collapsed.width)} px, ${collapsed.scanned} elements)`,
      // The width guard keeps this from passing while the rail is still open;
      // the scanned count keeps it from passing on an empty query.
      collapsed.width > 0 &&
        collapsed.width < 120 &&
        collapsed.scanned > 3 &&
        collapsed.overflowing.length === 0,
      collapsed.overflowing.length > 0 ? `past the edge: ${collapsed.overflowing.join(", ")}` : ""
    );
    await page.close();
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
