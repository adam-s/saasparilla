// Gate ledger tool. `status` prints the board; `pass <id>` flips a gate to
// passing ONLY if its evidence artifact exists and is non-empty (done is a
// file, not a claim). There is deliberately no `fail` reset besides hand-git.
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ledgerPath = resolve(root, "gates.json");
const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));

const [, , cmd, id] = process.argv;

if (cmd === "status" || cmd === undefined) {
  let failing = 0;
  for (const [gid, g] of Object.entries(ledger.gates)) {
    if (g.status !== "passing") failing++;
    console.log(`${g.status === "passing" ? "PASS" : "FAIL"}  ${gid}  ${g.gate}`);
  }
  console.log(`${Object.keys(ledger.gates).length - failing}/${Object.keys(ledger.gates).length} gates passing`);
  process.exit(0);
}

if (cmd === "pass") {
  const g = ledger.gates[id];
  if (!g) {
    console.error(`unknown gate '${id}' — valid: ${Object.keys(ledger.gates).join(", ")}`);
    process.exit(1);
  }
  const artifact = resolve(root, g.artifact);
  let size = 0;
  try {
    size = statSync(artifact).size;
  } catch {
    console.error(`gate ${id} NOT flipped: evidence artifact ${g.artifact} does not exist`);
    process.exit(1);
  }
  if (size === 0) {
    console.error(`gate ${id} NOT flipped: evidence artifact ${g.artifact} is empty`);
    process.exit(1);
  }
  g.status = "passing";
  writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + "\n");
  console.log(`gate ${id} → passing (evidence: ${g.artifact}, ${size} bytes)`);
  process.exit(0);
}

console.error("usage: node scripts/gates.mjs [status|pass <id>]");
process.exit(1);
