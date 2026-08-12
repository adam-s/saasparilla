// POST /query — the metric-query plane both frontends and the MCP tool use.
import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { QueryService } from "./query.service.ts";
import { validateQuery } from "./query.validate.ts";
import type { QueryResponse } from "./query.types.ts";

@ApiTags("query")
@Controller()
export class QueryController {
  constructor(private readonly queries: QueryService) {}

  @Post("query")
  @HttpCode(200)
  @ApiOperation({ summary: "Metric query: metrics × groupBy × filters × time buckets" })
  @ApiResponse({ status: 200, description: "{ rows, annotations, nextCursor }" })
  async query(@Body() body: unknown): Promise<QueryResponse> {
    const req = validateQuery(body);
    const watermarkVersion = await this.queries.watermarkVersion();
    return this.queries.execute(req, watermarkVersion);
  }
}
