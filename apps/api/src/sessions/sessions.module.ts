import { Module } from "@nestjs/common";
import { QueryModule } from "../query/query.module.ts";
import { SessionsController } from "./sessions.controller.ts";
import { SessionsService } from "./sessions.service.ts";

@Module({
  imports: [QueryModule], // CacheService + the shared watermark/timezone
  controllers: [SessionsController],
  providers: [SessionsService],
})
export class SessionsModule {}
