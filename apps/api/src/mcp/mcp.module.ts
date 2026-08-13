// The MCP plane. Imports the modules whose CONTROLLERS its tools call, so the
// container has them instantiated before McpService resolves them on init.
import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import { QueryModule } from "../query/query.module.ts";
import { DIGEST_QUEUE } from "../queues.ts";
import { SessionsModule } from "../sessions/sessions.module.ts";
import { McpController } from "./mcp.controller.ts";
import { McpService } from "./mcp.service.ts";

@Module({
  // LlmModule is @Global, so LlmService and its controller are already
  // available; the queue registration is what `regenerate_digest` needs.
  imports: [BullModule.registerQueue({ name: DIGEST_QUEUE }), QueryModule, SessionsModule],
  controllers: [McpController],
  providers: [McpService],
  exports: [McpService],
})
export class McpModule {}
