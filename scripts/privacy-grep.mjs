// The privacy tripwire (06-verification.md §CI, 07-agent-runbook.md §Forbidden
// regardless): nothing derived from the maintainer's REAL Claude Code sessions
// may be committed — no fixture captured from `~/.claude`, no real project
// name, no session title.
//
// This matters more now than it did as a local-only repo: the tree has a
// remote, so a leak is a push away and cannot be un-pushed. The names on this
// machine include a job-hunting project whose children are named after real
// companies. Those must never reach a commit.
//
// TWO CHECKS, and the script says which ones it could actually run:
//
//   real-name check   enumerates the project names from `~/.claude/projects`,
//                     the source of truth for what is real HERE, and greps the
//                     tracked tree for each. Only possible on a developer
//                     machine — CI has no such directory.
//   pattern check     transcript artifacts and absolute home paths, which are
//                     recognizable without knowing whose machine it is. Runs
//                     everywhere, including CI.
//
// A check that cannot see anything must SAY so rather than print a green tick:
// a silent skip is how this becomes decoration. In CI the real-name check is
// reported as SKIPPED, not passed.
//
// Usage:
//   node scripts/privacy-grep.mjs            # tracked files at HEAD
//   node scripts/privacy-grep.mjs --history  # every blob in every commit
//
// --history is the pre-push check. Deleting a leaked file in a later commit
// does not remove it from the history a push would upload.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
// IMPORTED, not copied. The redactor scrubs secrets at ingest and this refuses
// to let one be committed — the same question at two boundaries, and two
// copied lists is how they drift apart. Requires --experimental-strip-types,
// which the `privacy` pnpm script passes.
import { SECRET_PATTERNS } from "../apps/api/src/ingest/redact.ts";

const HISTORY = process.argv.includes("--history");

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });

/** This repo's own name is not a leak — it is the subject. Nothing else gets
 *  an exemption, and each one that ever does must state why on this line. */
const SELF = new Set([
  "saasparilla", // the repo itself — the subject, not a leak
  // Span is the company this repo is interview prep FOR. AGENTS.md names it in
  // its first sentence and the whole product exists to demonstrate their stack.
  // It is public context the maintainer chose, not something read out of a
  // transcript, so flagging 214 deliberate mentions would be noise.
  "span",
]);

/** Real project names that are ordinary technical words. Matching them would
 *  flag prose everywhere and train a reader to ignore this output — the failure
 *  mode that makes a tripwire decoration. Named individually rather than hidden
 *  behind a length heuristic, so the judgement is visible and arguable. */
const TOO_GENERIC = new Set([
  "blog", "clap", "rust", "temp", "language", "language2", "education", "instructor",
  "separate", "compsec", "intercept", "intercept2", "leetcode", "agent-spec",
  "agent-specification", "deep-research", "job-search", "pma", "cairn", "grpo",
  "toolkit", // matches image.toolkit.fluxcd.io and prompt-toolkit in a uv lock
]);

/** The maintainer's OWN other projects, named in docs and code comments as
 *  deliberate provenance ("the hnswered pattern", "alphadidactic's timezone
 *  postmortem"). Those are attributions the maintainer chose to write, not
 *  something read out of a transcript, so they are allowed IN PROSE.
 *
 *  They are still forbidden in test data. That is the distinction the runbook
 *  actually draws — "no fixture captured from ~/.claude, no real project names,
 *  no session titles IN TESTS" — and it is enforced below rather than left to
 *  whoever edits a fixture next. `goldseam` was seeded as a project name across
 *  four test files and one eval set; it is now `driftwood`. */
const ACKNOWLEDGED = new Set([
  "alphadidactic",
  "callbench",
  "goldseam",
  "hnswered",
  "job-hunter",
  "qa-relocator",
]);

/** Where an acknowledged name may NOT appear: anything that feeds a test. */
const IS_TEST_DATA = (where) =>
  /(^|\/)(evals|fixtures)\//.test(where) ||
  /\.(test|spec|e2e)\.[jt]sx?$/.test(where) ||
  /(^|\/)tools\/seed\./.test(where);

/** Real project names, enumerated from the two places that actually know: the
 *  transcript store Claude Code writes, and the projects directory itself.
 *
 *  The WHOLE name is matched, never its segments. An earlier version split on
 *  hyphens and produced 88 "names" including `docs`, `loop`, `agent` and
 *  `claude` — 1,700 hits of pure noise. A project identifier is distinctive as
 *  a unit and meaningless in pieces. */
function realProjectNames() {
  const names = new Set();
  let sawAnything = false;

  // 1. The transcript store: `-Users-<user>-Projects-<name>` — the remainder
  //    after the prefix is the project as Claude Code recorded it.
  try {
    for (const entry of readdirSync(join(homedir(), ".claude", "projects"))) {
      // `-Users-` is macOS; Linux stores `-home-`. Written for one platform,
      // this silently UNDER-ENUMERATED on the other — the real-name check
      // would have reported "clean" on a Linux contributor's machine while
      // reading none of their project names.
      const match = /^-(?:Users|home)-[^-]+-Projects-(.+)$/.exec(entry);
      sawAnything = true;
      if (match !== null && !match[1].startsWith(".")) names.add(match[1]);
    }
  } catch {
    /* no store here — CI */
  }

  // 2. The projects directory: the names a path or a doc would actually use.
  try {
    for (const entry of readdirSync(join(homedir(), "Projects"))) {
      sawAnything = true;
      if (!entry.startsWith(".")) names.add(entry); // .git, .DS_Store — not projects
    }
  } catch {
    /* not this machine */
  }

  if (!sawAnything) return null;
  return new Set(
    [...names].filter(
      (name) => name.length >= 4 && !SELF.has(name) && !TOO_GENERIC.has(name.toLowerCase()),
    ),
  );
}

/** Recognizable without knowing whose machine this is, so these run in CI too. */
const PATTERNS = [
  {
    id: "home-path",
    // A real absolute home path. `/Users/<name>/` or `/home/<name>/`, but not
    // the placeholder ones the fixtures deliberately use.
    re: /(?:\/Users|\/home)\/(?!demo\b|runner\b|user\b|test\b|someone\b|you\b)[a-z][a-z0-9._-]{2,}\//gi,
    why: "an absolute path into a real home directory",
    // WARN, not BLOCK. The threat this file exists for is transcript content —
    // session titles, prompts, other people's project names. The maintainer's
    // own macOS username in their own private repo is not that. It is still
    // reported every run, because "we decided it was fine" and "nobody looked"
    // must not look the same.
    severity: "warn",
  },
  {
    id: "transcript-fixture",
    // A CONCRETE path only. `~/.claude/projects/**` and
    // `~/.claude/projects/<munged-cwd>/...` are how the spec DESCRIBES the
    // store — documentation, not a leak. The leak is a named directory.
    re: /~\/\.claude\/projects\/(?![*<{])[^\s"'`)]+/g,
    why: "a concrete path into the real transcript store",
  },
  {
    id: "session-uuid-jsonl",
    // A transcript filename: Claude Code names session files <uuid>.jsonl.
    // Not the obviously-synthetic ones the fixtures use (all-2s, all-0s): a
    // uuid built from a single repeated digit came from a keyboard, not from
    // Claude Code.
    re: /\b(?!(\w)\1{7}-)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl\b/gi,
    why: "a real session transcript filename",
  },
];

/** Files whose JOB is to hold specimen secrets. A regex cannot tell a fake
 *  token from a real one, so the suites that prove the redactor works would
 *  otherwise flag themselves forever — and a tripwire that always fires is one
 *  nobody reads.
 *
 *  Named individually with the reason, never a directory glob: a NEW file does
 *  not get to join this list quietly. Everything here asserts ON the redaction
 *  patterns, which is why it must contain what they match. */
const SPECIMEN_FILES = new Set([
  "apps/api/src/ingest/redact.ts", // defines the patterns; its source matches them
  "apps/api/src/ingest/redact.test.ts",
  "fixtures/pipeline/redaction-cases.json", // the shared redaction corpus
  "apps/api/test/ingest.e2e.test.ts", // asserts redaction end to end
  "services/scrubber/tests/test_redact.py", // the Python half of the same
  "scripts/privacy-grep.mjs", // this file names the classes it looks for
]);

/** Known-fake VALUES, allow-listed by value rather than by file.
 *
 *  This is the tighter mechanism and the one to reach for first: exempting a
 *  whole file turns the check off for everything else in it, so a real key
 *  pasted into `support.ts` tomorrow would sail through. Allow-listing the
 *  literal keeps the file protected and excuses only the string that is
 *  provably not a secret. */
const FAKE_VALUES = [
  // AWS's OWN documented example key, from their published docs. It appears
  // in every AWS tutorial on earth and unlocks nothing.
  "AKIAIOSFODNN7EXAMPLE",
  // The lab Postgres credential, already public in the tracked compose file
  // and the .env.example the README tells you to copy. If this ever becomes
  // a secret, it is the wrong secret and the fix is not here.
  "saas:saas@",
  // The universal placeholder pair, in prose and regex comments.
  "user:pass@",
];

/** Files whose content is not shipped prose and would drown the report. */
const SKIP = /^(pnpm-lock\.yaml|.*\.(png|jpg|jpeg|gif|webp|woff2?|ico|pdf))$/;

/** Tracked files AND untracked ones that are not gitignored.
 *
 *  `ls-files` alone lists only what is already committed, which means a brand
 *  new file is invisible to this check until the commit that adds it has
 *  happened — exactly one commit too late. Found the hard way: this script's
 *  own first commit carried a real project name in a comment, passed `pnpm
 *  check` because it was not yet tracked, and failed the very next run.
 *
 *  --others --exclude-standard adds the working tree without the ignored
 *  noise, so the answer is "what a commit here would contain". */
function trackedFiles() {
  return git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
    .split("\0")
    .filter(Boolean);
}

/** Every blob that ever existed, deduped by oid. A file deleted three commits
 *  ago is still in what a push uploads. */
function historyBlobs() {
  // WITH object names. The first cut passed --no-object-names, which made the
  // specimen-file exemption unmatchable in history mode: every historical
  // version of the redaction corpus reported as a leak, 23 of them. A blob is
  // only exempt if we know what it was CALLED.
  const out = git("rev-list", "--objects", "--all", "--filter=blob:limit=2m");
  const paths = new Map();
  for (const line of out.split("\n")) {
    if (line === "") continue;
    const space = line.indexOf(" ");
    if (space === -1) continue; // a commit or tree — no path, not a blob
    const oid = line.slice(0, space);
    if (!paths.has(oid)) paths.set(oid, new Set());
    paths.get(oid).add(line.slice(space + 1));
  }
  const blobs = [];
  for (const [oid, names] of paths) {
    let type;
    try {
      type = git("cat-file", "-t", oid).trim();
    } catch {
      continue;
    }
    // A blob is a specimen if it EVER lived at a specimen path: the content is
    // the corpus regardless of which commit we are looking at.
    if (type === "blob") blobs.push({ oid, specimen: [...names].some((n) => SPECIMEN_FILES.has(n)) });
  }
  return blobs;
}

const findings = [];
const record = (where, line, id, text, why, severity = "block") =>
  findings.push({ where, line, id, text: text.slice(0, 120), why, severity });

/** History mode has no path to compare, so `historyBlobs` resolves the
 *  exemption and passes it in under this sentinel. */
const SPECIMEN_MARKER = "\u0000specimen";

function scan(where, content, names) {
  const lines = content.split("\n");
  const specimen = where === SPECIMEN_MARKER || SPECIMEN_FILES.has(where);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // A CREDENTIAL. This is the class that matters from M9 on: `flux bootstrap
    // gitea` mints a token, and `deploy/README.md` currently says token safety
    // is "enforced by discipline and review, not by a script". It is now
    // enforced by a script. The patterns come from redact.ts, so a pattern
    // added for the ingest path protects the commit path on the same day.
    if (!specimen)
      for (const { type, regex } of SECRET_PATTERNS) {
        regex.lastIndex = 0;
        const found = regex.exec(line);
        if (found !== null && !FAKE_VALUES.some((fake) => found[0].includes(fake)))
          record(
            where,
            i + 1,
            "credential",
            `${type}: ${found[0].slice(0, 24)}…`,
            `a ${type} — a committed credential is a rotated credential`,
          );
      }
    for (const pattern of PATTERNS) {
      pattern.re.lastIndex = 0;
      const match = pattern.re.exec(line);
      if (match !== null)
        record(where, i + 1, pattern.id, match[0], pattern.why, pattern.severity ?? "block");
    }
    if (names !== null)
      for (const name of names)
        // Word-bounded and case-insensitive, so a name embedded in a longer
        // identifier still matches. (No real example here — this file is
        // scanned like every other, and an illustration would BE the leak. It
        // is: an earlier draft named one and this check caught its own source.)
        if (
          new RegExp(`(?<![a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i").test(
            line,
          )
        ) {
          // Acknowledged names are provenance in prose and a LEAK in test data.
          if (ACKNOWLEDGED.has(name) && !IS_TEST_DATA(where)) continue;
          const why = ACKNOWLEDGED.has(name)
            ? `the real project '${name}' in TEST DATA — acknowledged in prose, never in a fixture`
            : `the real project '${name}'`;
          record(where, i + 1, "real-project-name", line.trim(), why);
        }
  }
}

const names = realProjectNames();

console.log(`privacy-grep: ${HISTORY ? "FULL HISTORY" : "working tree (tracked + untracked, ignoring .gitignore)"}`);
if (names === null)
  console.log(
    "  real-name check  SKIPPED — no ~/.claude/projects on this machine (expected in CI)",
  );
else console.log(`  real-name check  ${names.size} real project name(s) enumerated`);
console.log(`  pattern check    ${PATTERNS.length} patterns\n`);

if (HISTORY) {
  const blobs = historyBlobs();
  console.log(`  scanning ${blobs.length} blob(s) across every commit…\n`);
  for (const { oid, specimen } of blobs) {
    let content;
    try {
      content = git("cat-file", "-p", oid);
    } catch {
      continue;
    }
    if (content.includes("\0")) continue; // binary
    scan(specimen ? SPECIMEN_MARKER : `blob ${oid.slice(0, 10)}`, content, names);
  }
} else {
  for (const file of trackedFiles()) {
    if (SKIP.test(file)) continue;
    let content;
    try {
      if (statSync(file).size > 2_000_000) continue;
      content = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (content.includes("\0")) continue;
    scan(file, content, names);
  }
}

const blocking = findings.filter((finding) => finding.severity === "block");

if (findings.length === 0) {
  console.log(
    names === null
      ? "privacy-grep: clean on patterns — REAL-NAME CHECK DID NOT RUN"
      : "privacy-grep: clean",
  );
  process.exit(0);
}

// Group so one leaked name across forty files reads as one problem.
const byId = new Map();
for (const finding of findings) {
  const key = `${finding.id}:${finding.why}`;
  if (!byId.has(key)) byId.set(key, []);
  byId.get(key).push(finding);
}
for (const [key, group] of byId) {
  console.log(`${group[0].severity === "block" ? "FAIL" : "WARN"}  ${key} — ${group.length} hit(s)`);
  for (const finding of group.slice(0, 6))
    console.log(`        ${finding.where}:${finding.line}  ${finding.text}`);
  if (group.length > 6) console.log(`        …and ${group.length - 6} more`);
}
console.log(
  `\nprivacy-grep: ${blocking.length} blocking, ${findings.length - blocking.length} warning(s)` +
    ` across ${byId.size} class(es)`,
);
process.exit(blocking.length === 0 ? 0 : 1);
