// The two LLM-backed endpoints (03-api.md).
//
// `/digest/latest` deliberately does NOT require a provider: the spec keeps
// digest history readable without one, and "none yet" is `{ digest: null }` —
// never a 404, never an error. `/ask` needs a live provider and says so with
// 503 LLM_UNAVAILABLE rather than pretending.
import { Body, Controller, Get, HttpCode, Inject, Post, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Pool } from "pg";
import { ApiError } from "../common/errors.ts";
import { RateLimit, RateLimitGuard } from "../common/rate-limit.guard.ts";
import { PG_POOL } from "../db.ts";
import { AskService, type AskResult } from "./ask.service.ts";
import { LlmService } from "./llm.service.ts";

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
  constructor(
    private readonly llm: LlmService,
    private readonly asks: AskService,
    @Inject(PG_POOL) private readonly pool: Pool,
  ) {}

  @Get("digest/latest")
  @ApiOperation({ summary: "Most recent weekly digest, or null when none exists yet" })
  @ApiResponse({ status: 200, description: '{ "digest": Digest | null }' })
  async latestDigest(): Promise<{ digest: Digest | null }> {
    const { rows } = await this.pool.query<{
      week_start: Date;
      body_md: string;
      model: string;
      generated_at: Date;
    }>(
      `select week_start, body_md, model, generated_at
         from digests order by week_start desc limit 1`,
    );
    const row = rows[0];
    if (row === undefined) return { digest: null };
    return {
      digest: {
        // A UTC calendar day, formatted as one. toISOString() on a DATE column
        // would shift it in any timezone west of UTC and report the Sunday.
        weekStart: row.week_start.toISOString().slice(0, 10),
        bodyMd: row.body_md,
        model: row.model,
        generatedAt: row.generated_at.toISOString(),
      },
    };
  }

  @Post("ask")
  @HttpCode(200) // 03-api.md documents 200, not Nest's POST default of 201
  @RateLimit(10) // 03-api.md gives /ask its own, tighter window: model calls cost
  @ApiOperation({ summary: "Natural-language question → answer + the /query body that backs it" })
  @ApiResponse({ status: 200, description: "{ answer, query, rows }" })
  @ApiResponse({ status: 422, description: "VALIDATION when the model's query fails validation" })
  @ApiResponse({ status: 503, description: "LLM_UNAVAILABLE when no provider resolved" })
  async ask(@Body() body: Record<string, unknown>): Promise<AskResult> {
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

    // The 503 for a missing provider is raised inside AskService, not here:
    // `pnpm ask` and the MCP plane reach the same service without passing
    // through this controller, and a guard only the HTTP path runs is a guard
    // the other callers do not have.
    return this.asks.ask(question);
  }
}
