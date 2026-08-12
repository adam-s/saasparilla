// The two LLM-backed endpoints. In M3 no provider is wired (see provider.ts),
// so /ask answers 503 LLM_UNAVAILABLE. /digest/latest deliberately does NOT:
// 03-api.md keeps digest history readable without a provider, and "none yet"
// is `{ digest: null }`, never a 404 and never an error.
import { Body, Controller, Get, Post, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { ApiError } from "../common/errors.ts";
import { RateLimit, RateLimitGuard } from "../common/rate-limit.guard.ts";
import { resolveProvider } from "./provider.ts";

export interface Digest {
  weekStart: string;
  bodyMd: string;
  model: string;
  generatedAt: string;
}

const ALLOWED_ASK_FIELDS = new Set(["question"]);

@ApiTags("llm")
@UseGuards(RateLimitGuard)
@Controller()
export class LlmController {
  @Get("digest/latest")
  @ApiOperation({ summary: "Most recent weekly digest, or null when none exists yet" })
  @ApiResponse({ status: 200, description: '{ "digest": Digest | null }' })
  latestDigest(): { digest: Digest | null } {
    // The digests table arrives with the M8 migration; until then zero rows is
    // the honest answer, and it is exactly the contract's empty state.
    return { digest: null };
  }

  @Post("ask")
  @RateLimit(10) // 03-api.md gives /ask its own, tighter window: model calls cost
  @ApiOperation({ summary: "Natural-language question → answer + the /query body that backs it" })
  @ApiResponse({ status: 503, description: "LLM_UNAVAILABLE when no provider resolved" })
  ask(@Body() body: Record<string, unknown>): never {
    if (typeof body !== "object" || body === null || Array.isArray(body))
      throw new ApiError("VALIDATION", "Body must be a JSON object.");
    for (const key of Object.keys(body)) {
      if (!ALLOWED_ASK_FIELDS.has(key))
        throw new ApiError("UNKNOWN_FIELD", `Unknown field '${key}'. Valid fields: question.`, {
          field: key,
        });
    }
    const question = body["question"];
    if (typeof question !== "string" || question.length < 1 || question.length > 500)
      throw new ApiError("VALIDATION", "question is required and must be 1–500 characters.", {
        field: "question",
      });

    throw new ApiError(
      "LLM_UNAVAILABLE",
      `No LLM provider is available (resolved '${resolveProvider()}'). Ask is disabled; every other endpoint works unchanged.`,
    );
  }
}
