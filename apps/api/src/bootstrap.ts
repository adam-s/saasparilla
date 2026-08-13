// Everything applied to a Nest app besides its modules, in one place so the
// server and the e2e suite cannot drift: a body limit only main.ts applied, or
// a filter only the tests applied, is a difference that makes the suite lie.
import type { INestApplication } from "@nestjs/common";
import { json } from "express";
import { ApiErrorFilter } from "./common/errors.ts";
import { MAX_BODY_BYTES } from "./common/limits.ts";
import { MediaTypeGuard } from "./common/media-type.guard.ts";
import { httpMetricsMiddleware } from "./common/metrics/http-metrics.middleware.ts";
import { resolveAnalyticsTimezone } from "./query/timezone.ts";
import { setupSwagger } from "./swagger.ts";

export function configureApp(app: INestApplication): void {
  // Fail on a bad zone HERE, deliberately. It already failed at startup, but
  // only by accident: McpService reads the timezone in onModuleInit, so the
  // throw came from a module that has nothing to do with configuration and
  // would stop happening the moment MCP was removed or made lazy. Every bucket
  // boundary in the product is computed in this value; a process that cannot
  // resolve it should not serve.
  resolveAnalyticsTimezone(process.env);
  // First in the chain: a request rejected by the body parser or a guard is
  // still a request, and the RED metrics that skip failures are the ones that
  // look healthiest during an outage.
  app.use(httpMetricsMiddleware);
  // Enforced by the parser, not by a content-length check: a chunked request
  // declares no length, so a header check alone is trivially bypassable.
  //
  // /hooks parses ANY content type as JSON. Its contract answers 200 to
  // everything that parses, so a sender with a MISSING Content-Type used to
  // get a lying 200 while express.json silently skipped the body — the event
  // was dropped with no signal to either side. Mounted first so it claims
  // /hooks before the general parser.
  app.use("/hooks", json({ limit: MAX_BODY_BYTES, type: () => true }));
  app.use(json({ limit: MAX_BODY_BYTES }));
  app.useGlobalGuards(new MediaTypeGuard());
  app.useGlobalFilters(new ApiErrorFilter());
  setupSwagger(app);
}
