import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { TerminusModule } from "@nestjs/terminus";
import { DbModule } from "./db.ts";
import { HealthController } from "./health.controller.ts";
import { IngestModule } from "./ingest/ingest.module.ts";
import { RedisModule } from "./redis.ts";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: [".env"] }),
    TerminusModule,
    DbModule,
    RedisModule,
    IngestModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
