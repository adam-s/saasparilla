// GET /metadata/* — the self-describing surface. The web apps hardcode no
// metric ids, no units, and no tooltip text: they read them from here, so the
// catalog in metrics.catalog.ts is the single source of truth for both.
import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import type { RollupMode } from "core";
import { defaultRange, isDateString } from "../common/dates.ts";
import { ApiError } from "../common/errors.ts";
import { RateLimitGuard } from "../common/rate-limit.guard.ts";
import { CacheService } from "./cache.service.ts";
import { METRIC_ROLES, catalog, type CatalogEntry } from "./metrics.catalog.ts";
import { ProjectsService, type ProjectNode } from "./projects.service.ts";
import { QueryService } from "./query.service.ts";
import { LlmService } from "../llm/llm.service.ts";
import type { ProviderName } from "../llm/provider.ts";

const MODES: RollupMode[] = ["hierarchical", "leaf-only"];
const PROJECT_PARAMS = new Set(["mode", "start", "end", "fresh"]);

@ApiTags("metadata")
@UseGuards(RateLimitGuard)
@Controller("metadata")
export class MetadataController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly queries: QueryService,
    private readonly cache: CacheService,
    private readonly llm: LlmService,
  ) {}

  @Get("metrics")
  @ApiOperation({
    summary: "Metric catalog: id, name, unit, description, groupBys — plus dashboard slots",
  })
  metrics(): { metrics: CatalogEntry[]; roles: Record<string, string> } {
    return { metrics: catalog(), roles: { ...METRIC_ROLES } };
  }

  @Get("projects")
  @ApiOperation({ summary: "Project tree with session counts, hierarchical or leaf-only" })
  @ApiQuery({ name: "mode", required: false, enum: MODES })
  @ApiQuery({ name: "start", required: false, description: "YYYY-MM-DD, default 30 days ago" })
  @ApiQuery({ name: "end", required: false, description: "YYYY-MM-DD, default today" })
  async projectTree(
    @Query() params: Record<string, string>,
  ): Promise<{ tree: ProjectNode[]; mode: RollupMode }> {
    for (const key of Object.keys(params))
      if (!PROJECT_PARAMS.has(key))
        throw new ApiError(
          "UNKNOWN_FIELD",
          `Unknown query parameter '${key}'. Valid: ${[...PROJECT_PARAMS].join(", ")}.`,
          { field: key },
        );

    const mode = (params["mode"] ?? "hierarchical") as RollupMode;
    if (!MODES.includes(mode))
      throw new ApiError("VALIDATION", `mode must be one of ${MODES.join(", ")}.`, {
        field: "mode",
      });

    const tz = this.queries.timezone;
    const fallback = defaultRange(tz);
    const start = params["start"] ?? fallback.start;
    const end = params["end"] ?? fallback.end;
    for (const [field, value] of [
      ["start", start],
      ["end", end],
    ])
      if (!isDateString(value))
        throw new ApiError("VALIDATION", `${field} must be a date as YYYY-MM-DD.`, { field });
    if (end < start)
      throw new ApiError("VALIDATION", `end (${end}) is before start (${start}).`, { field: "end" });

    const watermarkVersion = await this.queries.watermarkVersion();
    const key = this.cache.key(watermarkVersion, {
      route: "GET /metadata/projects",
      mode,
      start,
      end,
      tz,
    });
    return this.cache.through(
      key,
      params["fresh"] === "1",
      async () => ({ tree: await this.projects.tree(start, end, mode, tz), mode }),
      "/metadata/projects",
    );
  }

  @Get("features")
  @ApiOperation({ summary: "Feature flags — the web renders LLM panels only when llm is true" })
  features(): { llm: boolean; llmProvider: ProviderName; timezone: string } {
    // Asked of the SERVICE, not re-resolved here: `llm` must mean "this
    // process can actually reach a provider", and a second resolver could
    // answer differently from the one the endpoints use.
    //
    // `timezone` is additive to 03-api.md's documented shape (logged as a
    // deviation in DECISIONS). It is here rather than only in
    // `annotations.timezone` because of an ordering problem: the browser must
    // know the zone BEFORE it can compute the date window of its first query,
    // and annotations only arrive with the answer. Same reason PostHog puts it
    // in project settings rather than inferring it per request.
    return {
      llm: this.llm.available,
      llmProvider: this.llm.providerName,
      timezone: this.queries.timezone,
    };
  }

  @Get("ingest")
  @ApiOperation({
    summary:
      "Ingest heartbeat: when the scanner last confirmed the disk state, when data last changed",
  })
  async ingest(): Promise<{
    lastScanAt: string | null;
    lastDataAt: string | null;
    watermarkVersion: number;
  }> {
    // Never cached: this endpoint's one job is saying how fresh things are.
    return this.queries.ingestStatus();
  }
}
