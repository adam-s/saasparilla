// Asserts the three M0 harness artifacts exist and are well-formed
// (runbook §Harness: a run once shipped with its guardrails silently absent;
// this script is the tripwire). Exit 1 on any failure.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    failures++;
    console.error(`FAIL  ${name}: ${e.message}`);
  }
};

check("gates.json parses and every gate has status+artifact", () => {
  const ledger = JSON.parse(readFileSync(resolve(root, "gates.json"), "utf8"));
  const ids = Object.keys(ledger.gates);
  if (ids.length < 11) throw new Error(`expected ≥11 gates, found ${ids.length}`);
  for (const [id, g] of Object.entries(ledger.gates)) {
    if (!["failing", "passing"].includes(g.status)) throw new Error(`${id} bad status`);
    if (!g.artifact || !g.gate) throw new Error(`${id} missing artifact/gate`);
  }
});

check(".claude/settings.json denies the irreversible", () => {
  // What this asserts CHANGED on 2026-08-13, when push stopped being
  // forbidden. The old list checked for a plain "git push" deny, which the
  // new "git push --force" entry still satisfies as a SUBSTRING — so it would
  // have kept passing even if every push guardrail were deleted. A check that
  // can pass for the wrong reason is not a check.
  //
  // The line now is: irreversible operations are denied, ordinary push is not.
  // "No direct push to main" is deliberately absent — a prefix pattern cannot
  // express a branch, and branch protection enforces it server-side.
  const s = JSON.parse(readFileSync(resolve(root, ".claude/settings.json"), "utf8"));
  const deny = s.permissions?.deny ?? [];
  const has = (needle) => deny.some((d) => d.includes(needle));
  for (const needle of [
    "git push --force",
    "git push -f",
    "git filter-branch",
    "git reset",
    "git rebase",
    "~/.claude",
  ])
    if (!has(needle)) throw new Error(`missing deny for '${needle}'`);
  if ((s.permissions?.allow ?? []).length === 0)
    throw new Error("no read-only evidence commands allowed");

  // The $comment is the FOURTH place the push policy is written (runbook,
  // build-protocol, ci.md, here) and the one nothing else reads — so it is the
  // one that goes stale silently. This does not try to parse prose; it checks
  // the specific sentence that already went stale once: the comment claiming
  // the repo has no remote, while push is allowed two lines below it.
  const comment = String(s.$comment ?? "");
  const claimsNoPush = /never push|no push|repo stays local|no remotes/i.test(comment);
  const pushAllowed = (s.permissions?.allow ?? []).some((a) => a.includes("git push"));
  if (claimsNoPush && pushAllowed)
    throw new Error("$comment says the repo does not push, but `git push` is in allow");
  if (comment.length < 40) throw new Error("$comment does not explain the guardrails");
});

check("every file under the 100-line cap is under it", () => {
  // AGENTS.md's first hard rule is "this file and every file under `.agents/`
  // stays <= 100 lines", and until now exactly ONE file was checked —
  // build-protocol.md, which the rule does not even name. AGENTS.md itself and
  // every skill under `.agents/` could grow without limit.
  //
  // ENUMERATED from git rather than listed here, so a new skill is covered the
  // day it is added instead of the day someone remembers this file.
  const capped = execFileSync("git", ["ls-files", "-z", "AGENTS.md", ".agents", ".claude/rules"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((f) => f.endsWith(".md"));
  if (capped.length < 3) throw new Error(`enumeration found only ${capped.length} capped file(s)`);
  const over = [];
  for (const file of capped) {
    const lines = readFileSync(resolve(root, file), "utf8").trimEnd().split("\n").length;
    if (lines > 100) over.push(`${file} (${lines})`);
  }
  if (over.length > 0) throw new Error(`over the 100-line cap: ${over.join(", ")}`);
});

check("temp/ is gitignored", () => {
  execFileSync("git", ["check-ignore", "temp/SCRATCH.md"], { cwd: root });
});

check("init.sh exists and is executable", () => {
  execFileSync("test", ["-x", resolve(root, "init.sh")]);
});

if (failures > 0) {
  console.error(`harness assert: ${failures} failure(s)`);
  process.exit(1);
}
console.log("harness assert: all green");
