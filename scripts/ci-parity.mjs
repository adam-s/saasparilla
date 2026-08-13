// Does the GitHub workflow actually run what `pnpm ci-local` runs?
//
// The thesis in docs/ci.md is "local == CI by construction": CI is a thin
// wrapper around pnpm scripts, so the two cannot disagree. A thesis nothing
// checks decays the first time somebody adds a step to the YAML "just for CI",
// and then the laptop is green and the pull request is red.
//
// This asserts the construction, not the intention:
//
//   1. the workflow's ONLY `run:` step is `node scripts/ci-local.mjs`
//   2. the toolchain versions in the YAML match this repo's
//   3. every third-party action is pinned to a commit SHA
//   4. no source file imports a path whose CASE differs from the file on disk
//
// (4) is the one that exists because of the hardware. macOS is
// case-insensitive and ubuntu-latest is not, so `import "./Foo"` for a file
// named `foo.ts` runs perfectly here and fails only in CI — the single most
// common "works on my Mac" break, and one no amount of running the same
// commands locally can catch.
//
// The workflow is parsed with a real YAML parser rather than grepped. A
// verifier that re-derives its input's syntax is a second implementation to be
// wrong in a new way.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve, relative, basename } from "node:path";
import { parse } from "yaml";

const ROOT = resolve(import.meta.dirname, "..");
const WORKFLOW = join(ROOT, ".github", "workflows", "ci.yml");

const failures = [];
const fail = (check, detail) => failures.push({ check, detail });
const ok = (check, detail) => console.log(`  ok    ${check.padEnd(28)} ${detail}`);

console.log("ci-parity — the workflow runs what ci-local runs\n");

// ---------------------------------------------------------------- 1. delegation
const workflow = parse(readFileSync(WORKFLOW, "utf8"));
const jobs = Object.entries(workflow.jobs ?? {});
if (jobs.length === 0) fail("workflow parses", "no jobs found in ci.yml");

/** Every `run:` in the file, with the job it belongs to. */
const runSteps = [];
for (const [jobName, job] of jobs)
  for (const step of job.steps ?? [])
    if (typeof step.run === "string") runSteps.push({ jobName, run: step.run.trim() });

const DELEGATE = "node scripts/ci-local.mjs";
const strays = runSteps.filter((step) => step.run !== DELEGATE);
if (runSteps.length === 0) fail("delegation", "the workflow has no `run:` step at all");
else if (strays.length > 0)
  fail(
    "no CI-only logic",
    `${strays.length} run-step(s) that are not '${DELEGATE}':\n` +
      strays.map((step) => `        ${step.jobName}: ${step.run.split("\n")[0]}`).join("\n") +
      "\n        Every pipeline step belongs in scripts/ci-local.mjs, so the laptop runs it too.",
  );
else ok("no CI-only logic", `${runSteps.length} run-step(s), all '${DELEGATE}'`);

// The delegation is worth nothing if the entry point does not exist or the
// step list is empty — check the thing itself, not just the string naming it.
const listed = execFileSync("node", [join(ROOT, "scripts", "ci-local.mjs"), "--list"], {
  encoding: "utf8",
})
  .split("\n")
  .filter(Boolean);
if (listed.length < 3) fail("ci-local has steps", `only ${listed.length} step(s) declared`);
else ok("ci-local has steps", `${listed.length}: ${listed.join(", ")}`);

// ---------------------------------------------------------------- 2. toolchain
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const localNodeMajor = process.version.replace(/^v/, "").split(".")[0];
const localPnpm = (pkg.packageManager ?? "").replace(/^pnpm@/, "");

const withUses = [];
for (const [, job] of jobs) for (const step of job.steps ?? []) if (step.uses) withUses.push(step);

const nodeStep = withUses.find((step) => step.uses.startsWith("actions/setup-node"));
const workflowNode = String(nodeStep?.with?.["node-version"] ?? "");
if (workflowNode.split(".")[0] !== localNodeMajor)
  fail(
    "node version",
    `workflow pins node ${workflowNode || "(unset)"}, this machine runs ${process.version}`,
  );
else ok("node version", `${workflowNode} matches local ${process.version}`);

const pnpmStep = withUses.find((step) => step.uses.startsWith("pnpm/action-setup"));
const workflowPnpm = String(pnpmStep?.with?.version ?? "");
// An unset version is CORRECT: pnpm/action-setup reads `packageManager` from
// package.json, which is one source of truth instead of two.
if (workflowPnpm !== "" && workflowPnpm !== localPnpm)
  fail("pnpm version", `workflow pins pnpm ${workflowPnpm}, package.json says ${localPnpm}`);
else
  ok(
    "pnpm version",
    workflowPnpm === "" ? `from packageManager (${localPnpm})` : `${workflowPnpm}`,
  );

// ---------------------------------------------------------------- 3. SHA pins
// docs/ci.md §Security orthodoxy: the tj-actions/changed-files compromise
// (CVE-2025-30066) hit ~23k repos and SHA-pinning was the complete mitigation.
// A tag is a moving pointer somebody else controls.
const unpinned = withUses
  .map((step) => step.uses)
  .filter((uses) => !/^[^@]+@[0-9a-f]{40}$/.test(uses));
if (unpinned.length > 0)
  fail("actions SHA-pinned", `not pinned to a 40-char SHA:\n        ${unpinned.join("\n        ")}`);
else ok("actions SHA-pinned", `${withUses.length} action(s)`);

// permissions: {} at the top, granted per job — same section of ci.md.
if (workflow.permissions === undefined || Object.keys(workflow.permissions ?? {}).length > 0)
  fail("permissions", "expected `permissions: {}` at workflow level, granted per job");
else ok("permissions", "{} at workflow level");

// ---------------------------------------------------------------- 4. import case
/** Tracked source files — git is the authority on what ships. */
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
  .split("\0")
  .filter((file) => /\.(ts|tsx|mts|mjs|js|jsx)$/.test(file));

/** Real directory entries, cached. This is the whole trick: on a
 *  case-insensitive filesystem `existsSync` says yes to the wrong case, so the
 *  only way to see the truth is to list the directory and compare bytes. */
const listing = new Map();
const entriesOf = (dir) => {
  if (!listing.has(dir)) {
    try {
      listing.set(dir, new Set(readdirSync(dir)));
    } catch {
      listing.set(dir, new Set());
    }
  }
  return listing.get(dir);
};

const IMPORT = /(?:^|\n)\s*(?:import|export)[^'"\n]*from\s*["'](\.[^"']+)["']|import\(\s*["'](\.[^"']+)["']/g;
const caseProblems = [];
for (const file of tracked) {
  const absolute = join(ROOT, file);
  let source;
  try {
    source = readFileSync(absolute, "utf8");
  } catch {
    continue;
  }
  IMPORT.lastIndex = 0;
  let match;
  while ((match = IMPORT.exec(source)) !== null) {
    const specifier = match[1] ?? match[2];
    const target = resolve(dirname(absolute), specifier);
    // Only check specifiers that resolve to a real path here; an extensionless
    // import that TypeScript resolves is checked at its .ts form too.
    const candidates = [target, `${target}.ts`, `${target}.tsx`, `${target}.js`, `${target}.mjs`];
    for (const candidate of candidates) {
      if (!existsSync(candidate)) continue;
      try {
        if (statSync(candidate).isDirectory()) break;
      } catch {
        break;
      }
      const name = basename(candidate);
      if (!entriesOf(dirname(candidate)).has(name))
        caseProblems.push(
          `${file}: imports '${specifier}' but the file on disk is ` +
            `'${[...entriesOf(dirname(candidate))].find((e) => e.toLowerCase() === name.toLowerCase()) ?? "?"}'`,
        );
      break;
    }
  }
}
if (caseProblems.length > 0)
  fail(
    "import case (linux)",
    `these resolve on macOS and FAIL on the runner:\n        ${caseProblems.join("\n        ")}`,
  );
else ok("import case (linux)", `${tracked.length} source file(s)`);

/** Two tracked paths differing only by case cannot both exist on a checkout of
 *  a case-insensitive filesystem — one silently clobbers the other. */
const byLower = new Map();
for (const file of execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
  .split("\0")
  .filter(Boolean)) {
  const key = file.toLowerCase();
  if (!byLower.has(key)) byLower.set(key, []);
  byLower.get(key).push(file);
}
const collisions = [...byLower.values()].filter((group) => group.length > 1);
if (collisions.length > 0)
  fail("path collisions", collisions.map((group) => group.join(" vs ")).join("\n        "));
else ok("path collisions", `${byLower.size} tracked path(s), no case collisions`);

// ----------------------------------------------------------------------------
console.log("");
if (failures.length === 0) {
  console.log("ci-parity: clean — the workflow is a wrapper, not a second pipeline");
  process.exit(0);
}
for (const failure of failures) console.log(`FAIL  ${failure.check}\n        ${failure.detail}`);
console.log(`\nci-parity: ${failures.length} problem(s)`);
process.exit(1);
