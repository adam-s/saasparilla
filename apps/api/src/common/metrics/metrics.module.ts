// Wires the scrape-time gauges to the live objects they sample, and serves
// /metrics.
//
// The registry is a process singleton while a Nest app is not, so wiring is a
// lifecycle concern: an app that shuts down un-registers its providers, and
// the gauges go back to emitting no sample rather than a stale one. (In the
// e2e suite that means the LAST app booted owns the gauges — which is why the
// metrics tests boot exactly one app and assert deltas.)
import {
  Inject,
  Injectable,
  Module,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import type { Queue } from "bullmq";
import type { Pool } from "pg";
import { PG_POOL } from "../../db.ts";
import { INGEST_QUEUE, IngestModule } from "../../ingest/ingest.module.ts";
import { MetricsController } from "./metrics.controller.ts";
import { setNewestIngestedMtime, setPoolProvider, setQueueProvider } from "./registry.ts";

@Injectable()
export class MetricsWiring implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @InjectQueue(INGEST_QUEUE) private readonly queue: Queue,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    setPoolProvider(() => ({
      total: this.pool.totalCount,
      idle: this.pool.idleCount,
      waiting: this.pool.waitingCount,
    }));
    setQueueProvider(async () => {
      const counts = await this.queue.getJobCounts("waiting", "active", "failed");
      return [
        {
          queue: this.queue.name,
          waiting: counts["waiting"] ?? 0,
          active: counts["active"] ?? 0,
          failed: counts["failed"] ?? 0,
        },
      ];
    });
    // Ingest lag must be right on the first scrape after a restart, not only
    // after the first sweep completes — the watermark already knows.
    try {
      const row = await this.pool.query<{ last_mtime: Date | null }>(
        "select last_mtime from ingest_watermark where id = 1",
      );
      const mtime = row.rows[0]?.last_mtime;
      if (mtime instanceof Date) setNewestIngestedMtime(mtime.getTime());
    } catch {
      /* no watermark table yet (pre-migration boot): the sweep will set it */
    }
  }

  onModuleDestroy(): void {
    setPoolProvider(null);
    setQueueProvider(null);
  }
}

@Module({
  imports: [IngestModule],
  controllers: [MetricsController],
  providers: [MetricsWiring],
})
export class MetricsModule {}
