// GET /sessions and GET /sessions/:id — everything the sessions table and the
// Session page need, cached on the same watermark-versioned key as /query.
import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from "@nestjs/swagger";
import { isDateString } from "../common/dates.ts";
import { ApiError } from "../common/errors.ts";
import { RateLimitGuard } from "../common/rate-limit.guard.ts";
import { CacheService } from "../query/cache.service.ts";
import { QueryService } from "../query/query.service.ts";
import {
  SessionsService,
  type ListParams,
  type SessionDetail,
  type SessionRow,
  type SortField,
  type TurnRow,
} from "./sessions.service.ts";

const LIST_PARAMS = new Set([
  "cursor",
  "limit",
  "sort",
  "projectPath",
  "shape",
  "model",
  "start",
  "end",
  "q",
  "fresh",
]);
const SORTS: SortField[] = ["started_at", "duration", "tokens", "cost"];
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

@ApiTags("sessions")
@UseGuards(RateLimitGuard)
@Controller("sessions")
export class SessionsController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly queries: QueryService,
    private readonly cache: CacheService,
  ) {}

  @Get()
  @ApiOperation({ summary: "Session list, keyset-paginated" })
  @ApiQuery({ name: "sort", required: false, description: "started_at|duration|tokens|cost, '-' for desc" })
  @ApiQuery({ name: "limit", required: false, description: `1–${MAX_LIMIT}, default ${DEFAULT_LIMIT}` })
  @ApiQuery({ name: "projectPath", required: false, description: "dotted path, DESCENDANT_OF semantics" })
  async list(
    @Query() params: Record<string, string>,
  ): Promise<{ sessions: SessionRow[]; nextCursor: string | null }> {
    const parsed = this.parseList(params);
    const tz = this.queries.timezone;
    const watermarkVersion = await this.queries.watermarkVersion();
    const key = this.cache.key(watermarkVersion, { route: "GET /sessions", ...parsed, tz });
    return this.cache.through(key, params["fresh"] === "1", () => this.sessions.list(parsed, tz));
  }

  @Get(":id")
  @ApiOperation({ summary: "One session with its turns and tool calls" })
  @ApiResponse({ status: 404, description: "NOT_FOUND — the message names the id" })
  async detail(
    @Param("id") id: string,
    @Query("fresh") fresh?: string,
  ): Promise<{ session: SessionDetail; turns: TurnRow[] }> {
    const watermarkVersion = await this.queries.watermarkVersion();
    const key = this.cache.key(watermarkVersion, { route: "GET /sessions/:id", id });
    return this.cache.through(key, fresh === "1", () => this.sessions.detail(id));
  }

  private parseList(params: Record<string, string>): ListParams {
    for (const key of Object.keys(params))
      if (!LIST_PARAMS.has(key))
        throw new ApiError(
          "UNKNOWN_FIELD",
          `Unknown query parameter '${key}'. Valid: ${[...LIST_PARAMS].join(", ")}.`,
          { field: key },
        );

    const limit = params["limit"] === undefined ? DEFAULT_LIMIT : Number(params["limit"]);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
      throw new ApiError("VALIDATION", `limit must be an integer between 1 and ${MAX_LIMIT}.`, {
        field: "limit",
      });

    const sortRaw = params["sort"] ?? "-started_at";
    const desc = sortRaw.startsWith("-");
    const sort = (desc ? sortRaw.slice(1) : sortRaw) as SortField;
    if (!SORTS.includes(sort))
      throw new ApiError(
        "VALIDATION",
        `sort must be one of ${SORTS.join(", ")}, optionally prefixed with '-' for descending.`,
        { field: "sort" },
      );

    for (const field of ["start", "end"] as const) {
      const value = params[field];
      if (value !== undefined && !isDateString(value))
        throw new ApiError("VALIDATION", `${field} must be a date as YYYY-MM-DD.`, { field });
    }
    if (params["start"] !== undefined && params["end"] !== undefined && params["end"] < params["start"])
      throw new ApiError("VALIDATION", `end is before start.`, { field: "end" });

    return {
      limit,
      cursor: params["cursor"] ?? null,
      sort,
      desc,
      ...(params["projectPath"] === undefined ? {} : { projectPath: params["projectPath"] }),
      ...(params["shape"] === undefined ? {} : { shape: params["shape"] }),
      ...(params["model"] === undefined ? {} : { model: params["model"] }),
      ...(params["start"] === undefined ? {} : { start: params["start"] }),
      ...(params["end"] === undefined ? {} : { end: params["end"] }),
      ...(params["q"] === undefined ? {} : { q: params["q"] }),
    };
  }
}
