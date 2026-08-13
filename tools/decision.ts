// Append a DECISIONS.md entry, in the right place, without anchor surgery.
//
// The decision protocol says "append ABOVE `## Conflicts` — a bare `>>`
// appends into the last section and misfiles it". Every agent has therefore
// been doing string surgery on an anchor line, and one session's entries still
// landed out of order and had to be re-sorted by hand. A rule that needs a
// careful hand every time is a rule waiting to be broken; this makes the
// correct placement the only placement.
//
// Usage:
//   pnpm decision "M9 broker-2: ... because ..."
//   pnpm decision --section Conflicts "spec X says A, spec Y says B — followed A"
//
// The date is stamped from the system clock rather than passed in, because a
// hand-typed date is the one field nobody checks. House style is long-form:
// state WHY, not just what (build-protocol §Decision protocol).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = join(ROOT, "docs", "product", "DECISIONS.md");

/** The sections DECISIONS.md defines, in file order. The main log is
 *  everything above the first of them. */
const SECTIONS = ["Conflicts", "Spec issues", "Blocked", "Awaiting maintainer"];

const argv = process.argv.slice(2);
const sectionIndex = argv.indexOf("--section");
const section = sectionIndex === -1 ? null : argv[sectionIndex + 1];
// The `-1` guard is load-bearing: without it, `sectionIndex + 1` is 0 when no
// --section is passed, and the filter silently eats the first argument — which
// is the entry text. Found by running the tool instead of reading it.
const text = argv
  .filter((_, i) => sectionIndex === -1 || (i !== sectionIndex && i !== sectionIndex + 1))
  .join(" ")
  .trim();

if (text === "") {
  console.error('usage: pnpm decision [--section <name>] "M9 thing: what, and WHY"');
  process.exit(2);
}
// A flag this tool does not know is not an entry. `pnpm decision --help`
// once appended the literal line "- 2026-08-13 --help" to the log, which then
// had to be hand-deleted from the one file whose whole point is append-only.
if (text.startsWith("-")) {
  console.error(`'${text.split(" ")[0]}' looks like a flag, not an entry — only --section exists.`);
  process.exit(2);
}
if (section !== null && !SECTIONS.includes(section)) {
  console.error(`unknown section '${section}' — expected one of: ${SECTIONS.join(", ")}`);
  process.exit(2);
}

// Local date, not UTC: these entries are read as "what happened that day" by a
// human in their own zone, and `toISOString()` would file a 9pm decision under
// tomorrow. (docs/temp/ci-boundaries.md §temporal — the same trap the product
// itself hit.)
const now = new Date();
const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
  now.getDate(),
).padStart(2, "0")}`;
const entry = `- ${stamp} ${text}`;

const source = readFileSync(FILE, "utf8");
const lines = source.split("\n");

/** Where the target section ends — the next `## ` heading, or EOF. */
const headingIndex = (name: string): number =>
  lines.findIndex((line) => line.trim() === `## ${name}`);

let insertAt: number;
if (section === null) {
  // The main log: immediately above the FIRST section heading, so the entry
  // lands at the end of the log and in chronological order.
  const firstSection = SECTIONS.map(headingIndex).filter((i) => i !== -1).sort((a, b) => a - b)[0];
  if (firstSection === undefined) {
    console.error("DECISIONS.md has no section headings — refusing to guess where the log ends");
    process.exit(1);
  }
  insertAt = firstSection;
  // Back up over the blank line(s) that separate the log from the heading.
  while (insertAt > 0 && lines[insertAt - 1]!.trim() === "") insertAt -= 1;
} else {
  let start = headingIndex(section);
  if (start === -1) {
    // Create it, in the canonical order. `## Blocked` did not exist until the
    // first gate needed it — and the first time an agent reaches for it is the
    // moment a gate cannot pass, which is the worst possible time for a tool
    // to refuse. The heading goes before the first LATER section so the file
    // keeps the order SECTIONS declares.
    const later = SECTIONS.slice(SECTIONS.indexOf(section) + 1)
      .map(headingIndex)
      .filter((i) => i !== -1)
      .sort((a, b) => a - b)[0];
    const at = later ?? lines.length;
    lines.splice(at, 0, `## ${section}`, "");
    start = at;
    console.log(`decision: created '## ${section}'`);
  }
  const next = SECTIONS.map(headingIndex).filter((i) => i > start).sort((a, b) => a - b)[0];
  insertAt = next ?? lines.length;
  while (insertAt > 0 && lines[insertAt - 1]!.trim() === "") insertAt -= 1;
}

lines.splice(insertAt, 0, entry);
writeFileSync(FILE, lines.join("\n"));
console.log(`decision: appended to ${section === null ? "the main log" : `## ${section}`}\n${entry}`);
