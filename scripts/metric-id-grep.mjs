#!/usr/bin/env node
// The tripwire behind "no metric-id string literals in the bundle"
// (04-web-app.md §Cross-cutting, 06-verification.md §CI gates): the web app
// asks the server which metric fills each dashboard slot, so a metric id
// appearing in dist/ means something started hardcoding the catalog again.
//
// Ids are read from the catalog source, never hand-listed — a metric added
// there is covered the same day. Usage: node scripts/metric-id-grep.mjs
import { readdir, readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const catalogPath = resolve(root, "apps/api/src/query/metrics.catalog.ts");
const distDir = resolve(root, "apps/web/dist");

const catalog = await readFile(catalogPath, "utf8");
const metricsBlock = catalog.slice(catalog.indexOf("export const METRICS"), catalog.indexOf("const BY_ID"));
const ids = [...metricsBlock.matchAll(/^\s*id:\s*"([^"]+)"/gm)].map((m) => m[1]);

if (ids.length === 0) {
  console.error("metric-id-grep: found no ids in metrics.catalog.ts — the parser is broken, not the bundle");
  process.exit(1);
}

async function* files(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else yield path;
  }
}

let checked = 0;
const hits = [];
try {
  for await (const path of files(distDir)) {
    if (!/\.(js|css|html|json)$/.test(path)) continue;
    checked += 1;
    const text = await readFile(path, "utf8");
    for (const id of ids)
      // Quoted only: `row.tokens.output` is a property path on the session
      // row's token counters and minifies to the same characters as the metric
      // id. A hardcoded id is always a STRING literal.
      if (new RegExp(`["'\`]${id.replace(/\./g, "\\.")}["'\`]`).test(text))
        hits.push(`${path.slice(root.length + 1)}: ${id}`);
  }
} catch {
  console.error(`metric-id-grep: no build at ${distDir.slice(root.length + 1)} — run \`pnpm --filter web build\` first`);
  process.exit(1);
}

if (checked === 0) {
  console.error("metric-id-grep: the build contains no scannable assets");
  process.exit(1);
}

if (hits.length > 0) {
  console.error(`metric-id-grep: ${hits.length} metric id(s) in the bundle — read them from /metadata/metrics instead:`);
  for (const hit of hits.slice(0, 20)) console.error(`  ${hit}`);
  process.exit(1);
}

console.log(`metric-id-grep: clean — ${ids.length} catalog ids absent from ${checked} built files`);
