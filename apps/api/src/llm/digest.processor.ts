// The digest as a scheduled job. BullMQ rather than a bare cron for the same
// reason ingest is: Redis is the job spine here, and a queue gives retries,
// backoff, a failed set the obs-admin board already shows, and one write verb
// the MCP plane can enqueue (T12.3).
import { InjectQueue, Processor, WorkerHost } from "@nestjs/bullmq";
import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Job, Queue } from "bullmq";
import { DIGEST_QUEUE } from "../queues.ts";
import { DigestService } from "./digest.service.ts";
import { LlmService } from "./llm.service.ts";

/** Monday 08:00, §T12.1. Local to the process, deliberately: the digest is a
 *  thing a person reads on Monday morning, and 08:00 UTC would land on Sunday
 *  evening for the maintainer. The WEEK it summarizes is UTC (see
 *  digest.service) — the schedule and the window are different clocks on
 *  purpose, and that is worth knowing rather than accidentally discovering. */
const WEEKLY_CRON = "0 8 * * 1";

@Processor(DIGEST_QUEUE)
export class DigestProcessor extends WorkerHost {
  private readonly log = new Logger(DigestProcessor.name);

  constructor(
    private readonly digests: DigestService,
    private readonly llm: LlmService,
  ) {
    super();
  }

  async process(job: Job): Promise<{ weekStart: string } | { skipped: string }> {
    if (!this.llm.available) {
      // Not a failure: a server with no provider is a supported state, and a
      // job that throws here would fill the failed set the budgets board
      // watches with something nobody can fix.
      this.log.log(`no LLM provider; skipping digest job ${job.id}`);
      return { skipped: "no provider" };
    }
    const result = await this.digests.generate();
    this.log.log(`digest written for week ${result.weekStart}`);
    return { weekStart: result.weekStart };
  }
}

@Injectable()
export class DigestScheduler implements OnModuleInit {
  private readonly log = new Logger(DigestScheduler.name);

  constructor(
    @InjectQueue(DIGEST_QUEUE) private readonly queue: Queue,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    // Off in tests: a scheduler persisted in Redis had an e2e app importing
    // real data into a fixture database once already (DECISIONS M3), and a
    // weekly job that fires during a suite would spend a model call.
    if (this.config.get("DIGEST_ENABLED") === "false") return;
    try {
      // A fixed scheduler id so a restart REPLACES the schedule rather than
      // stacking duplicates — the same rule the ingest sweep follows.
      await this.queue.upsertJobScheduler(
        "weekly-digest",
        { pattern: WEEKLY_CRON },
        { name: "weekly", opts: { removeOnComplete: 10, removeOnFail: 50, attempts: 2 } },
      );
    } catch (error) {
      this.log.warn(`could not schedule the weekly digest: ${(error as Error).message}`);
    }
  }
}
