// Run a test suite under hostile timezones and report only what the BASELINE
// did not already fail.
//
// A suite pinned to one zone cannot see a timezone bug, and a suite that passes
// in every zone is not evidence either — it usually means nothing under test
// depends on the zone at all. What is evidence is a DIFF: green at the host's
// zone, red at +14. This runs that comparison.
//
// Why a diff rather than a plain matrix: a suite with an unrelated failure
// would otherwise show that failure five times and bury the one that matters.
// The baseline is subtracted, so the output is exactly the tests the zone
// broke.
//
// Zones are chosen, not arbitrary — each one is a different way for date code
// to be wrong:
//   Pacific/Kiritimati   +14      the furthest ahead; "today" is tomorrow in UTC
//   Pacific/Niue         -11      the furthest behind; 25h from Kiritimati, so
//                                 the two are never on the same calendar day
//   Asia/Kathmandu       +05:45   an offset that is not a whole hour
//   Australia/Lord_Howe  +10:30   DST that shifts by THIRTY minutes
//   America/Santiago     southern-hemisphere DST that moves AT MIDNIGHT, so
//                                 local midnight does not exist twice a year
//
// Usage:
//   node scripts/tz-matrix.mjs                       # every workspace suite
//   node scripts/tz-matrix.mjs --filter core         # one workspace
//   node scripts/tz-matrix.mjs --zones UTC,Asia/Tokyo
//
// It sets TZ for the child process only. Never change the host's zone: a
// half-finished run would leave the machine lying about what time it is.
import { spawnSync } from "node:child_process";

const HOSTILE = [
  "Pacific/Kiritimati",
  "Pacific/Niue",
  "Asia/Kathmandu",
  "Australia/Lord_Howe",
  "America/Santiago",
];

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
};

const filter = arg("filter", null);
const zones = arg("zones", HOSTILE.join(",")).split(",").filter(Boolean);
const target = filter === null ? ["-r"] : ["--filter", filter];

/** Vitest prints one line per failure as `FAIL  <file> > <suite> > <test>`.
 *  Parsed rather than counted: two runs failing the same NUMBER of tests is not
 *  the same as failing the same tests.
 *
 *  Only the `FAIL` lines. The `×` summary lines name the same failures but
 *  carry a DURATION (`× a test 4ms`), so the identical failure reads as a
 *  different string between two runs and every pre-existing failure is
 *  reported as newly introduced. Found by the self-check below, which flagged a
 *  planted failure that the baseline was also failing. Durations are stripped
 *  anyway, in case a future vitest adds one here too.
 *
 *  The optional leading group is pnpm's own prefix. `pnpm -r test` — which is
 *  what the no-argument invocation documented above runs — writes every child
 *  line as `packages/core test:  FAIL  <file> > <suite> > <test>`, and an
 *  anchored /^\s*FAIL/ matched NONE of them. So the whole diff, the per-test
 *  naming and the confirm-before-report logic were inert in exactly the mode a
 *  reader gets by typing the command with no flags; only `--filter` worked.
 *  The package is kept in the identity, because two workspaces can hold the
 *  same test path and a bare filename would merge them. */
function run(zone) {
  const result = spawnSync("pnpm", [...target, "test"], {
    env: { ...process.env, TZ: zone },
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  const failures = new Set(
    [...output.matchAll(/^(?:(\S+)\s+\w+:\s+)?\s*FAIL\s+(.+?)\s*$/gm)].map((match) =>
      `${match[1] === undefined ? "" : `${match[1]} `}${match[2]}`
        .trim()
        .replace(/\s+\d+(?:\.\d+)?\s*m?s$/, ""),
    ),
  );
  return { failures, crashed: result.status !== 0 && failures.size === 0, output };
}

const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
console.log(`baseline: ${hostZone}${filter === null ? "" : ` (--filter ${filter})`}`);
const baseline = run(hostZone);
if (baseline.crashed) {
  // Not "0 new failures": a baseline that could not run has measured nothing,
  // and reporting green here is how a broken harness looks healthy.
  console.error("tz-matrix: the baseline run failed to execute — fix that first.\n");
  console.error(baseline.output.slice(-2000));
  process.exit(2);
}
console.log(`  ${baseline.failures.size} pre-existing failure(s)\n`);

let newFailures = 0;
for (const zone of zones) {
  const { failures, crashed, output } = run(zone);
  if (crashed) {
    console.error(`FAIL  ${zone} — suite did not run`);
    console.error(output.slice(-1000));
    newFailures += 1;
    continue;
  }
  const introduced = [...failures].filter((name) => !baseline.failures.has(name));
  if (introduced.length === 0) {
    console.log(`PASS  ${zone}`);
    continue;
  }

  // Confirm before reporting. A flaky test looks exactly like a
  // timezone-dependent one from a single run, and this repo has a known
  // intermittent (pipeline.e2e's relay) that produced a false FAIL here on its
  // first outing. Only a failure that reproduces in a second run of the same
  // zone is evidence; the rest is noise that would train a reader to ignore
  // this output.
  console.log(`....  ${zone} — ${introduced.length} new failure(s), confirming`);
  const second = run(zone);

  // A failure is dismissed as a flake ONLY on positive evidence that the second
  // run was green for it. Two ways the naive `second.failures.has(name)` test
  // manufactures that evidence without having it:
  //
  //   1. The second run CRASHED (docker died, port taken). `run()` then returns
  //      an empty failure set, so every real failure "did not reproduce" and the
  //      zone prints PASS with exit 0. Round 2 of the M8 review demonstrated
  //      this against a planted digest.e2e failure under Pacific/Niue — the
  //      exact bug this runner had just found.
  //   2. The name MOVED. A zone that breaks a `beforeAll` on the second run
  //      reports `FAIL <file>` where the first reported
  //      `FAIL <file> > <suite> > <test>`; nothing matches, so a worse failure
  //      reads as a flake. Matching the FILE too keeps that visible.
  //
  // Both resolve toward reporting. A false FAIL costs a re-run; a false PASS
  // costs the gate this script exists to protect.
  const file = (name) => name.split(" > ")[0];
  const reproduced = (name) =>
    second.crashed || second.failures.has(name) || [...second.failures].some((f) => file(f) === file(name));
  if (second.crashed) console.log(`      confirmation run did not execute — treating as reproduced`);
  const confirmed = introduced.filter(reproduced);
  const flaky = introduced.filter((name) => !reproduced(name));
  for (const name of flaky) console.log(`FLAKE ${zone} — did not reproduce: ${name}`);
  if (confirmed.length === 0) {
    console.log(`PASS  ${zone} (all new failures were flakes)`);
    continue;
  }
  newFailures += confirmed.length;
  console.log(`FAIL  ${zone} — ${confirmed.length} test(s) the baseline passed, not dismissed`);
  for (const name of confirmed) console.log(`        ${name}`);
}

console.log(
  `\n${newFailures === 0 ? "no" : newFailures} timezone-dependent failure(s) across ${zones.length} zones`,
);
process.exit(newFailures === 0 ? 0 : 1);
