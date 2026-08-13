// pg Pool as a Nest provider. One pool per process; the query counter exists
// so tests can assert cache hits (a second identical /query must not reach
// Postgres) without mocking the driver.
import { Global, Inject, Logger, Module, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Pool, types } from "pg";

// A Postgres `date` is a CALENDAR DATE, so it arrives as the string it is.
//
// By default node-postgres parses OID 1082 into a JS Date at LOCAL midnight,
// which turns a date into an instant and hands the caller a value whose meaning
// depends on the process's zone. Reading it back with `toISOString().slice(0,10)`
// then returns the day BEFORE for any server east of UTC — measured: a
// `week_start` of 2026-08-03 reads as 2026-08-02 under Asia/Tokyo. The comment
// at the one call site even warned about the hazard while performing it.
//
// Set here rather than at the call site because it is a statement about the
// TYPE, not about one query: no `date` column in this process is ever an
// instant, so no caller can make that mistake again.
types.setTypeParser(types.builtins.DATE, (value) => value);

export const PG_POOL = "PG_POOL";

export class PoolStats {
  queries = 0;
}

@Global()
@Module({
  providers: [
    PoolStats,
    {
      provide: PG_POOL,
      inject: [ConfigService, PoolStats],
      useFactory: (config: ConfigService, stats: PoolStats): Pool => {
        const pool = new Pool({
          connectionString: config.getOrThrow<string>("DATABASE_URL"),
          max: Number(config.get("PG_POOL_MAX") ?? 10),
        });
        // Without this listener the process DIES when Postgres restarts: pg
        // emits 'error' on every idle client it loses ("terminating connection
        // due to administrator command"), and an unhandled 'error' event is an
        // uncaught exception. Found by the M6 Postgres-down drill — a database
        // restart is maintenance, not an outage of the API. The pool discards
        // the broken client and dials a new one on the next query.
        pool.on("error", (error) => {
          new Logger("PgPool").warn(`idle client dropped: ${error.message}`);
        });
        const query = pool.query.bind(pool);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pg's query() is heavily overloaded; the passthrough keeps every signature
        pool.query = ((...args: any[]) => {
          stats.queries++;
          // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument
          return (query as any)(...args);
        }) as typeof pool.query;
        return pool;
      },
    },
  ],
  exports: [PG_POOL, PoolStats],
})
export class DbModule implements OnModuleDestroy {
  // the provider is registered under a string token, so the type alone
  // cannot resolve it — without @Inject the whole app fails to boot
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}
  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
