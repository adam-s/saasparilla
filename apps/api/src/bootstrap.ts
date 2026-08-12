// Everything applied to a Nest app besides its modules, in one place so the
// server and the e2e suite cannot drift: a body limit only main.ts applied, or
// a filter only the tests applied, is a difference that makes the suite lie.
import type { INestApplication } from "@nestjs/common";
import { json } from "express";
import { ApiErrorFilter } from "./common/errors.ts";
import { MAX_BODY_BYTES } from "./common/limits.ts";
import { MediaTypeGuard } from "./common/media-type.guard.ts";
import { setupSwagger } from "./swagger.ts";

export function configureApp(app: INestApplication): void {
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
