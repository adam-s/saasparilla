// `pnpm ingest [--dir <path>]` — one sweep, outside Nest, so the maintainer
// can import without running the server. The repeatable BullMQ job calls the
// same ScannerService.
import { Pool } from "pg";
import { ImporterService } from "./importer.service.ts";
import { ScannerService, defaultProjectsDir } from "./scanner.service.ts";

const argIndex = process.argv.indexOf("--dir");
const dir = argIndex === -1 ? defaultProjectsDir() : process.argv[argIndex + 1];

async function main(): Promise<void> {
  const url = process.env["DATABASE_URL"];
  if (url === undefined) throw new Error("DATABASE_URL is not set");
  if (dir === undefined) throw new Error("--dir needs a path");
  const pool = new Pool({ connectionString: url });
  try {
    const scanner = new ScannerService(pool, new ImporterService(pool));
    const started = Date.now();
    const r = await scanner.sweep(dir);
    console.log(
      `ingest ${dir}: ${r.sessionsUpserted} sessions from ${r.filesChanged}/${r.filesSeen} files ` +
        `in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    );
    if (r.malformedLines > 0) console.log(`  malformed lines: ${r.malformedLines}`);
    const unknown = Object.entries(r.unrecognized);
    if (unknown.length > 0)
      console.log(`  unrecognized records: ${unknown.map(([t, n]) => `${t}=${n}`).join(", ")}`);
    for (const e of r.errors) console.error(`  error: ${e}`);
    // a sweep that hit per-file errors is not a successful sweep
    if (r.errors.length > 0) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
