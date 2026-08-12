// GET /metrics — the one endpoint the obs stack integrates through
// (observability.md §1). Prometheus PULLS from here, which is what keeps the
// app free of any dependency on the obs stack: obs down means lost samples,
// never a broken API.
//
// Deliberately outside the rate limiter (a scrape every 15 s from one address
// would eventually trip it) and outside the OpenAPI product surface — it is an
// ops endpoint, documented as such.
import { Controller, Get, Header } from "@nestjs/common";
import { ApiExcludeEndpoint } from "@nestjs/swagger";
import { metricsContentType, metricsText } from "./registry.ts";

@Controller()
export class MetricsController {
  // prom-client owns the exposition format version; asking it beats a literal
  // that goes stale on a library bump.
  @Get("metrics")
  @ApiExcludeEndpoint()
  @Header("Content-Type", metricsContentType())
  @Header("Cache-Control", "no-store")
  async metrics(): Promise<string> {
    return metricsText();
  }
}
