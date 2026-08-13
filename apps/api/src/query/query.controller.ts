// POST /query — the metric-query plane both frontends and the MCP tool use.
import { Body, Controller, HttpCode, Post, UseGuards } from "@nestjs/common";
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { RateLimitGuard } from "../common/rate-limit.guard.ts";
import { CacheService } from "./cache.service.ts";
import { QueryService } from "./query.service.ts";
import { validateQuery } from "./query.validate.ts";
import {
  DEFAULT_LIMIT,
  MAX_FILTERS,
  MAX_LIMIT,
  MAX_METRICS,
  type QueryResponse,
} from "./query.types.ts";

@ApiTags("query")
@UseGuards(RateLimitGuard)
@Controller()
export class QueryController {
  constructor(
    private readonly queries: QueryService,
    private readonly cache: CacheService,
  ) {}

  @Post("query")
  @HttpCode(200)
  @ApiOperation({ summary: "Metric query: metrics × groupBy × filters × time buckets" })
  @ApiBody({
    description: "03-api.md §POST /query. Unknown fields are rejected.",
    schema: {
      type: "object",
      required: ["metrics", "timeDimension"],
      properties: {
        metrics: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_METRICS },
        groupBy: { type: "string", nullable: true, enum: ["project", "model", "tool", "shape"] },
        filters: {
          type: "array",
          maxItems: MAX_FILTERS,
          items: {
            type: "object",
            required: ["field", "op", "value"],
            properties: {
              field: { type: "string" },
              op: { type: "string", enum: ["EQ", "IN", "GTE", "LTE", "DESCENDANT_OF"] },
              value: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
            },
          },
        },
        timeDimension: {
          type: "object",
          required: ["start", "end"],
          properties: {
            granularity: { type: "string", nullable: true, enum: ["hour", "day", "week", "month"] },
            start: { type: "string", example: "2026-05-01" },
            end: { type: "string", example: "2026-08-12" },
          },
        },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT },
        cursor: { type: "string", nullable: true },
        fresh: { type: "boolean", default: false },
      },
    },
  })
  @ApiResponse({ status: 200, description: "{ rows, annotations, nextCursor }" })
  async query(@Body() body: unknown): Promise<QueryResponse> {
    const req = validateQuery(body);
    const watermarkVersion = await this.queries.watermarkVersion();
    // `fresh` is excluded from the key on purpose: a fresh read must overwrite
    // the entry the cached reads use, not live in a key of its own.
    // tz is part of the key: bucket labels and annotations.timezone are
    // derived from it, so two processes with different TZ must not share a
    // cached answer.
    const { fresh, ...keyable } = req;
    const key = this.cache.key(watermarkVersion, {
      route: "POST /query",
      tz: this.queries.timezone,
      ...keyable,
    });
    return this.cache.through(
      key,
      fresh,
      () => this.queries.execute(req, watermarkVersion),
      "/query",
    );
  }
}
