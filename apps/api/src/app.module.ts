import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { TerminusModule } from "@nestjs/terminus";
import { BullRootModule } from "./bull.module.ts";
import { MetricsModule } from "./common/metrics/metrics.module.ts";
import { RateLimitModule } from "./common/rate-limit.guard.ts";
import { DbModule } from "./db.ts";
import { HealthController } from "./health.controller.ts";
import { IngestModule } from "./ingest/ingest.module.ts";
import { LlmModule } from "./llm/llm.module.ts";
import { McpModule } from "./mcp/mcp.module.ts";
import { PerfController } from "./perf.controller.ts";
import { QueryModule } from "./query/query.module.ts";
import { RedisModule } from "./redis.ts";
import { SessionsModule } from "./sessions/sessions.module.ts";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: [".env"] }),
    TerminusModule,
    DbModule,
    RedisModule,
    BullRootModule,
    RateLimitModule,
    IngestModule,
    QueryModule,
    SessionsModule,
    MetricsModule,
    LlmModule,
    McpModule,
  ],
  controllers: [HealthController, PerfController],
})
export class AppModule {}
