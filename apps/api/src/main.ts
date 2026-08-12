import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.ts";
import { configureApp } from "./bootstrap.ts";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  configureApp(app);

  const port = Number(process.env["PORT"] ?? 3001);
  await app.listen(port);
  console.log(`api listening on :${port} (docs at /api-docs)`);
}
void bootstrap();
