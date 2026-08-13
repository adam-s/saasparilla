// The cross-language contract: fixtures/pipeline/*.json replayed through the
// TS implementations. services/scrubber/tests/test_parity.py replays the same
// files through the Python ones, and tools/pipeline-fixtures.ts only writes
// the file when both already agree — so a failure here means one side moved.
//
// It lives in test/ rather than beside the source because the src tsconfig is
// CommonJS and import.meta is how a test finds the repo's fixtures.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { reduceHookPayload, stripBodies } from "../src/ingest/hook-reduce.ts";
import { redactString } from "../src/ingest/redact.ts";

const fixture = <T>(name: string): T =>
  JSON.parse(
    readFileSync(join(import.meta.dirname, "..", "..", "..", "fixtures", "pipeline", name), "utf8"),
  ) as T;

/** Must equal tools/pipeline-fixtures.ts's NOW: the fallback cases were
 * generated with it, and a different value here would compare a fixed
 * expectation against this run's clock. */
const NOW = new Date("2026-08-12T18:30:00.000Z");

const reduction = fixture<{
  reduction: { name: string; input: Record<string, unknown>; expected: unknown }[];
  stripping: { name: string; input: Record<string, unknown>; expected: unknown }[];
}>("reduction-cases.json");

const redaction = fixture<{
  cases: { name: string; input: string; expected: string; counts: Record<string, number> }[];
}>("redaction-cases.json");

describe("shared fixture — hook reduction", () => {
  it.each(reduction.reduction)("$name", (testCase) => {
    expect(reduceHookPayload(testCase.input, NOW)).toEqual(testCase.expected);
  });
});

describe("shared fixture — body stripping", () => {
  it.each(reduction.stripping)("$name", (testCase) => {
    expect(stripBodies(testCase.input)).toEqual(testCase.expected);
  });
});

describe("shared fixture — redaction", () => {
  it.each(redaction.cases)("$name", (testCase) => {
    const result = redactString(testCase.input);
    expect(result.value).toBe(testCase.expected);
    expect(result.counts).toEqual(testCase.counts);
  });
});

it("the fixtures are not empty — an empty file would pass every case above", () => {
  expect(reduction.reduction.length + reduction.stripping.length).toBeGreaterThanOrEqual(19);
  expect(redaction.cases.length).toBeGreaterThanOrEqual(13);
});
