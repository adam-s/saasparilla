// The CI pipeline, as a script you can run on the laptop.
//
// The parity problem this solves: a workflow file written in YAML and a
// developer's habits written in muscle memory drift apart, and you find out on
// a pull request. docs/ci.md's thesis is that CI must be a THIN WRAPPER around
// pnpm scripts — "local and CI are identical because they run the same code,
// not because a simulator approximates CI".
//
// So this file is the pipeline, and `.github/workflows/ci.yml` calls it. There
// is no second list of steps to keep in sync: the workflow's only `run:` step
// is `node scripts/ci-local.mjs`, and `scripts/ci-parity.mjs` fails the build
// if that stops being true. CI-only logic is unrepresentable rather than
// discouraged.
//
// Usage:
//   node scripts/ci-local.mjs              # everything, exactly as CI runs it
//   node scripts/ci-local.mjs --list       # the step ids, for the parity check
//   node scripts/ci-local.mjs --from check # resume at a step, after a fix
//   node scripts/ci-local.mjs --no-services # services already up
//
// What this CANNOT tell you: the runner is linux/amd64 and this is probably
// darwin/arm64. Case-sensitive filesystems, glibc-vs-musl and native rebuilds
// are real differences no local script erases. `pnpm ci-parity` checks the
// case-sensitivity class specifically, because it is the one that bites a Mac.
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const value = (flag) => {
  const index = args.indexOf(flag);
  return index === -1 ? null : args[index + 1];
};

/** CI runs in UTC. Pinning it here is what makes a local run comparable — the
 *  ELT mart buckets days in UTC (AGENTS.md §Commands), so an unpinned laptop
 *  and the runner can disagree about which day a row belongs to. Timezone
 *  BREADTH is a different tool's job: `pnpm tz-matrix` deliberately runs the
 *  hostile zones this pins away. */
const CI_ENV = { TZ: "UTC", CI: "true", FORCE_COLOR: "1" };

/**
 * The pipeline. One list, consumed by this script AND asserted against the
 * workflow by `pnpm ci-parity`.
 *
 * `services` deliberately starts only postgres and redis rather than the whole
 * compose file: those are what `pnpm check` needs. Redpanda, the scrubber
 * image and the console belong to `pnpm pipeline:drills`, which is its own gate
 * with its own broker — bringing them up here would add minutes to every PR to
 * exercise nothing.
 */
export const STEPS = [
  {
    id: "services",
    title: "start Postgres and Redis from the same compose file the laptop uses",
    run: ["docker", "compose", "up", "-d", "postgres", "redis"],
  },
  {
    id: "wait",
    title: "wait for the services to actually accept connections",
    // `compose up --wait` treats a container with no healthcheck as ready the
    // moment it is RUNNING, and Postgres accepts connections a beat later. That
    // race is a flaky CI classic, so readiness is polled rather than assumed.
    fn: waitForServices,
  },
  {
    id: "install",
    title: "install dependencies from the lockfile, failing if it is stale",
    run: ["pnpm", "install", "--frozen-lockfile"],
  },
  {
    id: "migrate",
    title: "migrate the database",
    run: ["pnpm", "migrate"],
  },
  {
    id: "check",
    title: "typecheck, lint, every test suite, both builds, metric ids, privacy",
    run: ["pnpm", "check"],
  },
  {
    id: "harness",
    title: "assert the harness artifacts exist",
    run: ["node", "scripts/assert-harness.mjs"],
  },
  {
    id: "parity",
    title: "assert the workflow still delegates here and adds no CI-only logic",
    run: ["node", "scripts/ci-parity.mjs"],
  },
];

/** Tools the pipeline needs. Checked up front and reported with versions: a
 *  missing `uv` should fail in five seconds with its name, not four minutes in
 *  with a shell error from inside a pnpm script. */
const TOOLS = [
  { name: "node", args: ["-v"] },
  { name: "pnpm", args: ["-v"] },
  { name: "uv", args: ["--version"] },
  { name: "docker", args: ["--version"] },
];

function run(command, commandArgs, { quiet = false } = {}) {
  const result = spawnSync(command, commandArgs, {
    stdio: quiet ? "pipe" : "inherit",
    env: { ...process.env, ...CI_ENV },
    encoding: "utf8",
  });
  return { code: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function waitForServices() {
  const deadline = Date.now() + 90_000;
  const probes = [
    { name: "postgres", argv: ["compose", "exec", "-T", "postgres", "pg_isready", "-U", "saas"] },
    { name: "redis", argv: ["compose", "exec", "-T", "redis", "redis-cli", "ping"] },
  ];
  for (const probe of probes) {
    let ready = false;
    while (Date.now() < deadline) {
      if (run("docker", probe.argv, { quiet: true }).code === 0) {
        ready = true;
        break;
      }
      // Busy-wait in 500ms slices via a blocking sleep — no async needed here,
      // and `sleep` keeps this readable.
      spawnSync("sleep", ["0.5"]);
    }
    if (!ready) {
      console.error(`  ${probe.name} never became ready within 90s`);
      return 1;
    }
    console.log(`  ${probe.name} ready`);
  }
  return 0;
}

if (has("--list")) {
  console.log(STEPS.map((step) => step.id).join("\n"));
  process.exit(0);
}

const skipServices = has("--no-services");
const from = value("--from");
let started = from === null;

console.log("ci-local — the pipeline .github/workflows/ci.yml runs, on this machine\n");
console.log(`  platform ${process.platform}/${process.arch}   TZ=${CI_ENV.TZ}`);
for (const tool of TOOLS) {
  const { code, output } = run(tool.name, tool.args, { quiet: true });
  if (code !== 0) {
    console.error(`\nci-local: '${tool.name}' is required and is not on PATH.`);
    process.exit(127);
  }
  console.log(`  ${tool.name.padEnd(7)} ${output.trim().split("\n")[0]}`);
}
console.log("");

const started_at = Date.now();
const results = [];
for (const step of STEPS) {
  if (!started && step.id !== from) {
    results.push({ id: step.id, status: "skipped (--from)" });
    continue;
  }
  started = true;
  if (skipServices && (step.id === "services" || step.id === "wait")) {
    results.push({ id: step.id, status: "skipped (--no-services)" });
    continue;
  }

  console.log(`\n▶ ${step.id} — ${step.title}`);
  const at = Date.now();
  const code = step.fn !== undefined ? step.fn() : run(step.run[0], step.run.slice(1)).code;
  const seconds = ((Date.now() - at) / 1000).toFixed(1);

  if (code !== 0) {
    results.push({ id: step.id, status: `FAILED (${seconds}s)` });
    console.error(`\n✗ ci-local FAILED at step '${step.id}' after ${seconds}s`);
    console.error(`  reproduce just this step:  node scripts/ci-local.mjs --from ${step.id}`);
    console.error("\nsteps:");
    for (const result of results) console.error(`  ${result.status.padEnd(22)} ${result.id}`);
    process.exit(1);
  }
  results.push({ id: step.id, status: `ok (${seconds}s)` });
}

console.log(`\n✓ ci-local passed — ${((Date.now() - started_at) / 1000).toFixed(0)}s total\n`);
for (const result of results) console.log(`  ${result.status.padEnd(22)} ${result.id}`);
