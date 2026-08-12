// ioredis as a Nest provider. Redis is the job spine (BullMQ) and the shared
// query cache; a failure here must degrade, never break, so callers treat
// every Redis op as best-effort.
import { Global, Inject, Module, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";

export const REDIS = "REDIS";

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
