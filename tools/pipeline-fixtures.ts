// Regenerates fixtures/pipeline/*.json — the shared TS ↔ Python contract for
// reduction and redaction.
//
// The expected values are not hand-written and not taken from one side: this
// runs BOTH implementations over the inputs and writes only when they agree,
// case for case. A disagreement exits 1 and prints the first mismatch, which
// is the whole point — the fixture is worthless if it was generated from the
// implementation it is meant to police.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { redactString } from "../apps/api/src/ingest/redact.ts";
import { reduceHookPayload, stripBodies } from "../apps/api/src/ingest/hook-reduce.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = join(root, "fixtures", "pipeline");

interface RedactionFile {
  cases: { name: string; input: string; expected: string; counts: Record<string, number> }[];
  [key: string]: unknown;
}
/** Pins the "no usable timestamp" fallback on both sides; without it those
 * cases differ by however long the two interpreters took to start. */
const NOW = "2026-08-12T18:30:00.000Z";

interface ReductionFile {
  reduction: { name: string; input: Record<string, unknown>; expected: unknown }[];
  stripping: { name: string; input: Record<string, unknown>; expected: unknown }[];
  [key: string]: unknown;
}

const read = <T>(file: string): T => JSON.parse(readFileSync(join(fixtureDir, file), "utf8")) as T;
const redaction = read<RedactionFile>("redaction-cases.json");
const reduction = read<ReductionFile>("reduction-cases.json");

const python = JSON.parse(
  execFileSync(
    "uv",
    [
      "run",
      "--quiet",
      "--project",
      join(root, "services", "scrubber"),
      "python",
      join(root, "services", "scrubber", "tools", "dump_fixture_outputs.py"),
      fixtureDir,
      NOW,
    ],
    { encoding: "utf8" },
  ),
) as {
  redaction: { expected: string; counts: Record<string, number> }[];
  reduction: unknown[];
  stripping: unknown[];
};

let mismatches = 0;
const agree = (name: string, ts: unknown, py: unknown): boolean => {
  // Key order is not part of the contract; JSON.stringify of a sorted-key
  // clone is. Both sides build objects in their own field order.
  const canonical = (v: unknown): string => JSON.stringify(sortKeys(v));
  if (canonical(ts) === canonical(py)) return true;
  mismatches++;
  console.error(`MISMATCH ${name}\n  ts: ${canonical(ts)}\n  py: ${canonical(py)}`);
  return false;
};

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, sortKeys(v)]),
    );
  return value;
}

redaction.cases.forEach((testCase, i) => {
  const ts = redactString(testCase.input);
  const py = python.redaction[i];
  if (agree(`redaction/${testCase.name}`, ts, { value: py?.expected, counts: py?.counts })) {
    testCase.expected = ts.value;
    testCase.counts = ts.counts;
  }
});

reduction.reduction.forEach((testCase, i) => {
  const ts = reduceHookPayload(testCase.input, new Date(NOW));
  if (agree(`reduction/${testCase.name}`, ts, python.reduction[i])) testCase.expected = ts;
});

reduction.stripping.forEach((testCase, i) => {
  const ts = stripBodies(testCase.input);
  if (agree(`stripping/${testCase.name}`, ts, python.stripping[i])) testCase.expected = ts;
});

if (mismatches > 0) {
  console.error(`\n${mismatches} case(s) disagree — fixture NOT written.`);
  process.exit(1);
}

writeFileSync(join(fixtureDir, "redaction-cases.json"), JSON.stringify(redaction, null, 2) + "\n");
writeFileSync(join(fixtureDir, "reduction-cases.json"), JSON.stringify(reduction, null, 2) + "\n");
console.log(
  `pipeline fixtures: ${redaction.cases.length} redaction + ${reduction.reduction.length} reduction + ${reduction.stripping.length} stripping cases, both implementations agree`,
);
