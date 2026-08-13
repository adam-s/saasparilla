// The BullMQ root connection, registered once for the whole process.
//
// It used to live inside IngestModule, which made every other queue's module
// depend on ingest being loaded first — invisible until the day it isn't.
// forRootAsync is global in @nestjs/bullmq, so feature modules only
// registerQueue.
import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { redisConnectionOptions } from "./redis.ts";

@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: redisConnectionOptions(config.getOrThrow<string>("REDIS_URL")),
      }),
    }),
  ],
  exports: [BullModule],
})
export class BullRootModule {}
