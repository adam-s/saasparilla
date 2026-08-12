import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { json } from "express";
import { AppModule } from "./app.module.ts";
import { ApiErrorFilter } from "./common/errors.ts";
import { MAX_BODY_BYTES } from "./common/limits.ts";
import { setupSwagger } from "./swagger.ts";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  // Enforced by the parser, not by a content-length check: a chunked request
  // declares no length, so a header check alone is trivially bypassable.
  app.use(json({ limit: MAX_BODY_BYTES }));
  app.useGlobalFilters(new ApiErrorFilter());

  setupSwagger(app);

  const port = Number(process.env["PORT"] ?? 3001);
  await app.listen(port);
  console.log(`api listening on :${port} (docs at /api-docs)`);
}
void bootstrap();
