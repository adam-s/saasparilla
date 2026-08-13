// Shared e2e plumbing.
//
// The base URLs come from TEST_* variables that no suite rewrites (bootTestApp
// still writes DATABASE_URL/REDIS_URL for the app's own DI to read — but each
// boot writes them fresh, so file order cannot matter the way it did when the
// BASES themselves were read from the mutated variables).
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Pool } from "pg";
import Redis from "ioredis";
import { join } from "node:path";
import { AppModule } from "../src/app.module.ts";
import { configureApp } from "../src/bootstrap.ts";
import { migrate } from "../migrations/migrate.ts";

// The default points at the live database ONLY as the admin connection that
// creates/drops the per-suite databases (pgUrl swaps the name below); no suite
// ever queries or truncates the live rows. The M4 pass-2 reviewer declined to
// run the suite out of exactly this fear — hence the note.
export const BASE_PG =
  process.env["TEST_DATABASE_URL"] ?? "postgresql://saas:saas@localhost:5434/saasparilla";
export const BASE_REDIS = process.env["TEST_REDIS_URL"] ?? "redis://localhost:6381";

export const pgUrl = (database: string): string => BASE_PG.replace(/\/[^/]+$/, `/${database}`);
/** A dedicated logical Redis DB: db 0 is the dev stack's, and sharing it let a
 * persisted BullMQ job scheduler and a previous run's cache entries reach the
 * assertions. Registry (keep current — a collision looks like flake): 0 dev ·
 * 1 rate-limit-e2e · 2 timezone-e2e · 3 mcp-no-llm · 4 mcp-e2e · 5 ask-ratelimit · 6 ask-e2e · 7 ask-evals · 8 digest-e2e · 9 llm-e2e · 10 pipeline-drills ·
 * 11 pipeline-e2e · 12 shutdown-e2e · 13 metrics-e2e · 14 http-e2e ·
 * 15 query-e2e. Take the next free one DOWN from 15. */
export const redisUrl = (index: number): string => `${BASE_REDIS.replace(/\/\d+$/, "")}/${index}`;

export interface TestApp {
  app: INestApplication;
  pool: Pool;
}

/**
 * Fresh database, flushed Redis, real app — configured exactly as main.ts
 * configures it, and LISTENING: supertest otherwise opens and closes an
 * ephemeral server per request, which a hundred-request rate-limit burst
 * turns into a hundred listen/close cycles.
 */
export async function bootTestApp(options: {
  database: string;
  redisDb: number;
  env?: Record<string, string>;
  seed?: (pool: Pool) => Promise<void>;
  /** DI overrides applied to the real AppModule — the way to put a mock behind
   *  the WHOLE application (controller, guards, filters) instead of behind a
   *  hand-built service that skips the HTTP layer. `/ask` needs it: its route
   *  must be exercised without any path that could reach a live model. */
  overrides?: { provide: unknown; useValue: unknown }[];
}): Promise<TestApp> {
  const url = pgUrl(options.database);
  const admin = new Pool({ connectionString: BASE_PG });
  await admin.query(`drop database if exists ${options.database}`);
  await admin.query(`create database ${options.database}`);
  await admin.end();
  await migrate(url, join(import.meta.dirname, "..", "migrations"));

  const redis = new Redis(redisUrl(options.redisDb));
  await redis.flushdb();
  await redis.quit();

  process.env["DATABASE_URL"] = url;
  process.env["REDIS_URL"] = redisUrl(options.redisDb);
  process.env["INGEST_ENABLED"] = "false";
  // Kafka is the product default; `direct` is the test default. A suite that
  // wants the real journey passes env.TRANSPORT = "kafka" and needs both a
  // broker and a running scrubber — everything else asserts on `events` rows
  // that the scrubber, not the API, would otherwise be writing.
  process.env["TRANSPORT"] = "direct";
  for (const [key, value] of Object.entries(options.env ?? {})) process.env[key] = value;

  const pool = new Pool({ connectionString: url });
  if (options.seed !== undefined) await options.seed(pool);

  let builder = Test.createTestingModule({ imports: [AppModule] });
  for (const override of options.overrides ?? [])
    builder = builder.overrideProvider(override.provide).useValue(override.useValue);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ bodyParser: false });
  configureApp(app);
  await app.init();
  await app.listen(0);
  return { app, pool };
}
