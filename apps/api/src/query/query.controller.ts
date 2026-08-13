// POST /query — the metric-query plane both frontends and the MCP tool use.
import { Body, Controller, HttpCode, Post, UseGuards } from "@nestjs/common";
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { RateLimitGuard } from "../common/rate-limit.guard.ts";
import { CacheService } from "./cache.service.ts";
import { queryBodyJsonSchema } from "./query.schema.ts";
import { QueryService } from "./query.service.ts";
import { validateQuery } from "./query.validate.ts";
import { type QueryResponse } from "./query.types.ts";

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
    // The same schema the MCP `query_metrics` tool publishes, built from the
    // validator's own tables — this block used to be a hand-written copy and
    // had already drifted from the enums it claimed to describe.
    schema: queryBodyJsonSchema(),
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
