// Line-level JSONL parsing. A malformed line yields null (the caller counts);
// parseFile skips malformed lines — malformed count = non-empty lines minus
// parsed records, which is how the importer derives its drift metric.
import type { RawRecord } from "./records.ts";

export function parseLine(line: string): RawRecord | null {
  const trimmed = line.trim();
  if (trimmed === "") return null;
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  if (typeof (value as { type?: unknown }).type !== "string") return null;
  return value as RawRecord;
}

export function parseFile(text: string): RawRecord[] {
  const records: RawRecord[] = [];
  for (const line of text.split("\n")) {
    const record = parseLine(line);
    if (record !== null) records.push(record);
  }
  return records;
}

export function countNonEmptyLines(text: string): number {
  let n = 0;
  for (const line of text.split("\n")) if (line.trim() !== "") n++;
  return n;
}
