// The LLM plane as a module, exported so the query plane can ask "is a
// provider available" for `GET /metadata/features` without constructing a
// second resolver — one process must not disagree with itself about whether
// it has an LLM.
import { BullModule } from "@nestjs/bullmq";
import { Global, Module } from "@nestjs/common";
import { QueryModule } from "../query/query.module.ts";
import { DIGEST_QUEUE } from "../queues.ts";
import { DigestProcessor, DigestScheduler } from "./digest.processor.ts";
import { DigestService } from "./digest.service.ts";
import { LlmController } from "./llm.controller.ts";
import { LlmService } from "./llm.service.ts";

// Global because the feature flag is read from the metadata controller, which
// lives in the query module. The alternative — importing LlmModule there —
// makes the query plane depend on the LLM plane for a boolean.
@Global()
@Module({
  // QueryModule so the digest reads its numbers through the SAME service that
  // answers /query. A private SQL path here would be a second truth.
  imports: [BullModule.registerQueue({ name: DIGEST_QUEUE }), QueryModule],
  controllers: [LlmController],
  providers: [LlmService, DigestService, DigestProcessor, DigestScheduler],
  exports: [LlmService, DigestService, BullModule],
})
export class LlmModule {}
