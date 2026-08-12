// OpenAPI wiring, in its own file so the e2e suite can mount the exact same
// document the server serves. A spec assembled differently in tests is a spec
// that drifts without failing anything.
import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";

export function setupSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle("saasparilla")
    .setDescription("Personal engineering-intelligence API over Claude Code usage")
    .setVersion("0.1.0")
    .build();
  SwaggerModule.setup("api-docs", app, SwaggerModule.createDocument(app, config));
}
