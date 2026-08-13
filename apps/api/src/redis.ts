// ioredis as a Nest provider. Redis is the job spine (BullMQ) and the shared
// query cache; a failure here must degrade, never break, so callers treat
// every Redis op as best-effort.
import { Global, Inject, Module, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";

export const REDIS = "REDIS";

/**
 * BullMQ takes connection OPTIONS, not a URL, so the URL has to be taken apart
 * by hand — and the piece everyone forgets is the logical database in the
 * path. Without it every queue lands in db 0 no matter what REDIS_URL says,
 * which is how a test run's ingest sweeps ended up in the dev queue and left
 * four failed jobs there for the dashboard to find.
 */
export function redisConnectionOptions(url: string): {
  host: string;
  port: number;
  db: number;
  maxRetriesPerRequest: null;
} {
  const parsed = new URL(url);
  const path = parsed.pathname.replace(/^\//, "");
  const db = Number(path);
  return {
    host: parsed.hostname,
    port: Number(parsed.port === "" ? 6379 : parsed.port),
    db: path === "" || Number.isNaN(db) ? 0 : db,
    maxRetriesPerRequest: null, // BullMQ requires this
  };
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Redis =>
        new Redis(config.getOrThrow<string>("REDIS_URL"), {
          maxRetriesPerRequest: null, // BullMQ requires this
          lazyConnect: false,
          enableOfflineQueue: true,
        }),
    },
  ],
  exports: [REDIS],
})
export class RedisModule implements OnModuleDestroy {
  // string token ⇒ explicit @Inject (see DbModule)
  constructor(@Inject(REDIS) private readonly redis: Redis) {}
  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }
}
