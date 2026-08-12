#!/usr/bin/env node
// pnpm obs:up | obs:down | obs:status — the observability stack's own
// lifecycle, deliberately separate from the app's.
//
// `up` creates the shared network if the app stack has not: obs may come up
// with the app down (it will simply record a scrape failure), but the app must
// never need obs to start. That asymmetry is the isolation claim, made
// executable.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const COMPOSE_FILE = join(ROOT, "obs", "docker-compose.yml");
const NETWORK = "saas-obs";
const PROM = process.env["PROM_URL"] ?? "http://localhost:9090";
const GRAFANA = process.env["GRAFANA_URL"] ?? "http://localhost:3009";

const docker = (args, quiet = false) =>
  spawnSync("docker", args, { cwd: ROOT, stdio: quiet ? "pipe" : "inherit", encoding: "utf8" });

const compose = (args) => docker(["compose", "-f", COMPOSE_FILE, ...args]);

function ensureNetwork() {
  if (docker(["network", "inspect", NETWORK], true).status === 0) return;
  console.log(`creating docker network ${NETWORK} (the app stack usually owns it)`);
  docker(["network", "create", NETWORK]);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(url, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  return false;
}

async function targets() {
  const res = await fetch(`${PROM}/api/v1/targets`, { signal: AbortSignal.timeout(5000) });
  const body = await res.json();
  return body.data?.activeTargets ?? [];
}

async function reportTargets() {
  for (const target of await targets()) {
    const mark = target.health === "up" ? "up  " : "DOWN";
    const note = target.health === "up" ? "" : ` — ${target.lastError || "no error reported"}`;
    console.log(`  ${mark} ${target.labels.job} ${target.scrapeUrl}${note}`);
  }
}

const command = process.argv[2] ?? "up";

if (command === "up") {
  ensureNetwork();
  if (compose(["up", "-d"]).status !== 0) process.exit(1);
  if (!(await waitFor(`${PROM}/-/ready`, 60))) {
    console.error(`prometheus did not become ready at ${PROM}`);
    process.exit(1);
  }
  console.log(`\nprometheus  ${PROM}\ngrafana     ${GRAFANA} (dashboard: saasparilla)\n`);
  // Poll rather than sleep a scrape interval: /-/ready answers before the
  // scrape pools are registered, and a fixed sleep printed an empty target
  // list that looked exactly like a broken scrape config.
  const deadline = Date.now() + 30_000;
  let active = [];
  while (Date.now() < deadline && active.length === 0) {
    active = await targets();
    if (active.length === 0) await sleep(1000);
  }
  console.log("targets:");
  await reportTargets();
  console.log("\nobs-admin (M5 T9.4): pnpm --filter obs-admin dev");
} else if (command === "down") {
  process.exit(compose(["down"]).status ?? 0);
} else if (command === "status") {
  if (!(await waitFor(`${PROM}/-/ready`, 3))) {
    console.log(`prometheus is not reachable at ${PROM} — is the obs stack up? pnpm obs:up`);
    process.exit(0); // report-only: `status` never gates, obs-verify does
  }
  console.log("targets:");
  await reportTargets();
} else {
  console.error(`unknown command '${command}' — expected up | down | status`);
  process.exit(2);
}
