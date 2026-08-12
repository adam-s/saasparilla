import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { AppModule } from "./app.module.ts";
import { ApiErrorFilter } from "./common/errors.ts";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bodyParser: true });
  app.useGlobalFilters(new ApiErrorFilter());

  const config = new DocumentBuilder()
    .setTitle("saasparilla")
    .setDescription("Personal engineering-intelligence API over Claude Code usage")
    .setVersion("0.1.0")
    .build();
  SwaggerModule.setup("api-docs", app, SwaggerModule.createDocument(app, config));

  const port = Number(process.env["PORT"] ?? 3001);
  await app.listen(port);
  console.log(`api listening on :${port} (docs at /api-docs)`);
}
void bootstrap();
