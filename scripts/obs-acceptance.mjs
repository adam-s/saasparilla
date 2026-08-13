#!/usr/bin/env node
// obs-acceptance — 06-verification.md §Obs calls this check "automated: stop
// compose project, ui-spec still green". It was a human three-step until now,
// which is the M4 pattern of a spec-named tripwire that doesn't exist.
//
// The claim under test is the isolation one: the app must never NEED the obs
// stack. Structural greps can show the app holds no reference to :9090; only
// running the product with Prometheus removed shows it doesn't depend on it.
//
// Leaves the obs stack as it found it — up — so a failure here doesn't also
// leave the next run without Prometheus.
//
// Usage: node scripts/obs-acceptance.mjs [--api http://localhost:3001]
import { spawn } from "node:child_process";
import { parseArgs, ROOT } from "./lib/obs.mjs";

const args = parseArgs();
const API = args.get("api") ?? "http://localhost:3001";
const PROM = args.get("prometheus") ?? "http://localhost:9090";
const SCRUBBER = args.get("scrubber") ?? "http://localhost:8100";

const results = [];
const record = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : ` — ${detail}`}`);
};

const run = (command, argv) =>
  new Promise((resolve) => {
    const child = spawn(command, argv, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (out += b));
    child.on("close", (code) => resolve({ code, out }));
  });

const reachable = async (url) => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    return res.ok;
  } catch {
    return false;
  }
};

if (!(await reachable(`${API}/metrics`))) {
  console.error(`obs-acceptance: ${API}/metrics is not answering — start an API built from HEAD.`);
  process.exit(1);
}

// Since M6 the scrubber is a scrape target, and the last check here is "every
// target is up again". Failing that because nobody started the scrubber would
// be a broken run reported as a broken system.
if (!(await reachable(`${SCRUBBER}/metrics`))) {
  console.error(
    `obs-acceptance: ${SCRUBBER}/metrics is not answering — start it with \`pnpm scrubber\`.`,
  );
  process.exit(1);
}

// A run that begins with Prometheus already down proves nothing about
// stopping it, and would report a false PASS.
if (!(await reachable(`${PROM}/-/healthy`))) {
  console.error(`obs-acceptance: Prometheus must be UP at ${PROM} before this runs — pnpm obs:up.`);
  process.exit(1);
}

console.log("▸ stopping the obs stack");
const down = await run("pnpm", ["obs:down"]);
record("pnpm obs:down succeeded", down.code === 0, down.code === 0 ? "" : down.out.slice(-400));
record("Prometheus is actually gone", !(await reachable(`${PROM}/-/healthy`)), PROM);
record("the API still serves /metrics with no scraper", await reachable(`${API}/metrics`), API);

console.log("▸ running ui-spec against the obs-less stack");
const spec = await run("node", ["scripts/ui-spec.mjs"]);
const tally = spec.out.match(/(\d+)\/(\d+) checks passed/);
// The exit code alone would accept a ui-spec that ran 3 checks and passed
// them. Its own tally is the anti-vacuity floor: it must have run a full
// suite, and every check in it must have passed.
const MIN_CHECKS = 40;
const ran = tally === null ? 0 : Number(tally[2]);
const specPassed = tally === null ? 0 : Number(tally[1]);
record(
  "ui-spec is green with the obs stack down",
  spec.code === 0 && ran >= MIN_CHECKS && specPassed === ran,
  tally === null
    ? `no tally in ui-spec output — ${spec.out.slice(-300)}`
    : `${tally[0]}${ran < MIN_CHECKS ? ` — only ${ran} checks ran, expected ≥ ${MIN_CHECKS}` : ""}`
);

console.log("▸ restoring the obs stack");
const up = await run("pnpm", ["obs:up"]);
record("pnpm obs:up restored the stack", up.code === 0, up.code === 0 ? "" : up.out.slice(-400));

// Prometheus needs a moment to bind and a scrape interval to mark a target up.
let targets = null;
for (let attempt = 0; attempt < 30; attempt += 1) {
  try {
    const body = await fetch(`${PROM}/api/v1/targets`, { signal: AbortSignal.timeout(2_000) }).then(
      (r) => r.json()
    );
    targets = body.data?.activeTargets ?? [];
    if (targets.length > 0 && targets.every((t) => t.health === "up")) break;
  } catch {
    /* still starting */
  }
  await new Promise((resolve) => setTimeout(resolve, 2_000));
}
record(
  "every Prometheus target is up again",
  targets !== null && targets.length > 0 && targets.every((t) => t.health === "up"),
  (targets ?? []).map((t) => `${t.labels.job}=${t.health}`).join(", ")
);

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
