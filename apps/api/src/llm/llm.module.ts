// The LLM plane as a module, exported so the query plane can ask "is a
// provider available" for `GET /metadata/features` without constructing a
// second resolver — one process must not disagree with itself about whether
// it has an LLM.
import { Global, Module } from "@nestjs/common";
import { LlmController } from "./llm.controller.ts";
import { LlmService } from "./llm.service.ts";

// Global because the feature flag is read from the metadata controller, which
// lives in the query module. The alternative — importing LlmModule there —
// makes the query plane depend on the LLM plane for a boolean.
@Global()
@Module({
  controllers: [LlmController],
  providers: [LlmService],
  exports: [LlmService],
})
export class LlmModule {}
