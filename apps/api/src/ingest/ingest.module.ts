import { Injectable, Logger, Module, type OnModuleInit } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { BullModule, InjectQueue } from "@nestjs/bullmq";
import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import type { Pool } from "pg";
import { PG_POOL } from "../db.ts";
import { EventsController } from "./events.controller.ts";
import { EventsService } from "./events.service.ts";
import { ImporterService } from "./importer.service.ts";
import { ScannerService, defaultProjectsDir } from "./scanner.service.ts";

export const INGEST_QUEUE = "ingest";

// ImporterService and ScannerService take a bare Pool so the `pnpm ingest`
// CLI can construct them without booting the framework.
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
 * The scan runs as a BullMQ repeatable job, not a bare setInterval: Redis is
 * the job spine here, so the sweep gets retries with backoff, a visible failed
 * queue, and single-flight execution if a second API process ever starts.
 */
@Processor(INGEST_QUEUE)
export class IngestProcessor extends WorkerHost {
  private readonly log = new Logger(IngestProcessor.name);

  constructor(
    private readonly scanner: ScannerService,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(): Promise<{ sessions: number; changed: number }> {
    // INGEST_ENABLED=false must stop the WORKER, not just the scheduler: job
    // schedulers live in Redis and outlive the process that created them, so a
    // scheduler left by an earlier run had this worker importing real
    // transcripts into a test database that only meant to hold fixtures.
    if (this.config.get("INGEST_ENABLED") === "false") return { sessions: 0, changed: 0 };
    const dir = this.config.get<string>("CLAUDE_PROJECTS_DIR") ?? defaultProjectsDir();
    const result = await this.scanner.sweep(dir);
    for (const error of result.errors) this.log.warn(error);
    if (result.sessionsUpserted > 0)
      this.log.log(`swept ${dir}: ${result.sessionsUpserted} sessions upserted`);
    return { sessions: result.sessionsUpserted, changed: result.filesChanged };
  }
}

@Injectable()
export class IngestScheduler implements OnModuleInit {
  private readonly log = new Logger(IngestScheduler.name);

  constructor(
    @InjectQueue(INGEST_QUEUE) private readonly queue: Queue,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.get("INGEST_ENABLED") === "false") return;
    const everyMs = Number(this.config.get("INGEST_INTERVAL_MS") ?? 30_000);
    try {
      // BullMQ 6: job schedulers replace repeatable jobs. A fixed scheduler id
      // means a restart REPLACES the schedule instead of stacking duplicates.
      await this.queue.upsertJobScheduler(
        "ingest-sweep",
        { every: everyMs },
        {
          name: "sweep",
          opts: {
            removeOnComplete: 20,
            removeOnFail: 50,
            attempts: 3,
            backoff: { type: "exponential", delay: 5_000 },
          },
        },
      );
      await this.queue.add("sweep", {}, { removeOnComplete: 20, removeOnFail: 50 }); // once at boot
    } catch (e) {
      this.log.warn(`could not schedule the ingest sweep: ${(e as Error).message}`);
    }
  }
}

@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const url = new URL(config.getOrThrow<string>("REDIS_URL"));
        return {
          connection: {
            host: url.hostname,
            port: Number(url.port === "" ? 6379 : url.port),
            maxRetriesPerRequest: null,
          },
        };
      },
    }),
    BullModule.registerQueue({ name: INGEST_QUEUE }),
  ],
  controllers: [EventsController],
  providers: [
    EventsService,
    importerProvider,
    scannerProvider,
    IngestProcessor,
    IngestScheduler,
  ],
  exports: [EventsService, ScannerService, BullModule],
})
export class IngestModule {}
