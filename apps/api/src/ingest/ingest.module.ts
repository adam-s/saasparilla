import { Inject, Injectable, Module, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Pool } from "pg";
import { PG_POOL } from "../db.ts";
import { EventsController } from "./events.controller.ts";
import { EventsService } from "./events.service.ts";
import { ImporterService } from "./importer.service.ts";
import { ScannerService, defaultProjectsDir } from "./scanner.service.ts";

// Nest instantiates services with the injected pool; ImporterService and
// ScannerService take a bare Pool so the `pnpm ingest` CLI can construct them
// without booting the framework.
const importerProvider = {
  provide: ImporterService,
  inject: [PG_POOL],
  useFactory: (pool: Pool): ImporterService => new ImporterService(pool),
};

const scannerProvider = {
  provide: ScannerService,
  inject: [PG_POOL, ImporterService],
  useFactory: (pool: Pool, importer: ImporterService): ScannerService =>
    new ScannerService(pool, importer),
};

/**
 * Repeatable scan. BullMQ owns this cadence from M2 onward; until the queue
 * lands the interval is in-process, which keeps `pnpm dev` self-sufficient.
 */
@Injectable()
export class IngestScheduler implements OnModuleInit {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly scanner: ScannerService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    if (this.config.get("INGEST_ENABLED") === "false") return;
    const everyMs = Number(this.config.get("INGEST_INTERVAL_MS") ?? 30_000);
    const dir = this.config.get<string>("CLAUDE_PROJECTS_DIR") ?? defaultProjectsDir();
    const run = (): void => {
      void this.scanner.sweep(dir);
    };
    this.timer = setInterval(run, everyMs);
    this.timer.unref();
    run();
  }
}

@Module({
  controllers: [EventsController],
  providers: [EventsService, importerProvider, scannerProvider, IngestScheduler],
  exports: [EventsService, ScannerService],
})
export class IngestModule {}
