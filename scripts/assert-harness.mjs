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

check(".claude/settings.json has deny guardrails", () => {
  const s = JSON.parse(readFileSync(resolve(root, ".claude/settings.json"), "utf8"));
  const deny = s.permissions?.deny ?? [];
  for (const needle of ["git push", "git reset", "git rebase", "~/.claude"]) {
    if (!deny.some((d) => d.includes(needle))) throw new Error(`missing deny for '${needle}'`);
  }
  if ((s.permissions?.allow ?? []).length === 0)
    throw new Error("no read-only evidence commands allowed");
});

check(".claude/rules/build-protocol.md exists and is ≤100 lines", () => {
  const text = readFileSync(resolve(root, ".claude/rules/build-protocol.md"), "utf8");
  const lines = text.trimEnd().split("\n").length;
  if (lines > 100) throw new Error(`${lines} lines > 100 (AGENTS.md cap)`);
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
