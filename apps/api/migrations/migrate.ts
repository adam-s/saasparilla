// Tiny migration runner: applies *.sql in lexicographic order, each inside a
// transaction, recording its name. Running twice is a no-op. No ORM — the SQL
// is interview material (AGENTS.md).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

const here = dirname(fileURLToPath(import.meta.url));

export async function migrate(databaseUrl: string, dir = here): Promise<string[]> {
  const pool = new Pool({ connectionString: databaseUrl });
  const applied: string[] = [];
  try {
    await pool.query(
      `create table if not exists schema_migrations (
         name text primary key,
         applied_at timestamptz not null default now()
       )`,
    );
    const done = new Set(
      (await pool.query<{ name: string }>("select name from schema_migrations")).rows.map(
        (r) => r.name,
      ),
    );
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = readFileSync(join(dir, file), "utf8");
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query(sql);
        await client.query("insert into schema_migrations (name) values ($1)", [file]);
        await client.query("commit");
        applied.push(file);
      } catch (e) {
        await client.query("rollback");
        throw new Error(`migration ${file} failed: ${(e as Error).message}`);
      } finally {
        client.release();
      }
    }
    return applied;
  } finally {
    await pool.end();
  }
}

if (process.argv[1]?.endsWith("migrate.ts") === true) {
  const url = process.env["DATABASE_URL"];
  if (url === undefined) {
    console.error("DATABASE_URL is not set (copy apps/api/.env.example to .env)");
    process.exit(1);
  }
  migrate(url)
    .then((applied) => {
      console.log(
        applied.length === 0
          ? "migrate: already up to date"
          : `migrate: applied ${applied.length} — ${applied.join(", ")}`,
      );
    })
    .catch((e: Error) => {
      console.error(e.message);
      process.exit(1);
    });
}
