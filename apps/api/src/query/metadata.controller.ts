// GET /metadata/* — the self-describing surface. The web apps hardcode no
// metric ids, no units, and no tooltip text: they read them from here, so the
// catalog in metrics.catalog.ts is the single source of truth for both.
import { Controller, Get, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { RateLimitGuard } from "../common/rate-limit.guard.ts";
import { catalog, type CatalogEntry } from "./metrics.catalog.ts";
import { resolveProvider, type ProviderName } from "../llm/provider.ts";

@ApiTags("metadata")
@UseGuards(RateLimitGuard)
@Controller("metadata")
export class MetadataController {
  @Get("metrics")
  @ApiOperation({ summary: "Metric catalog: id, name, unit, description, groupBys" })
  metrics(): { metrics: CatalogEntry[] } {
    return { metrics: catalog() };
  }

  @Get("features")
  @ApiOperation({ summary: "Feature flags — the web renders LLM panels only when llm is true" })
  features(): { llm: boolean; llmProvider: ProviderName } {
    const provider = resolveProvider();
    return { llm: provider !== "none", llmProvider: provider };
  }
}
