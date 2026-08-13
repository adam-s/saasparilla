// The outbox relay: a BullMQ repeatable job, for the same reason the ingest
// sweep is one — retries with backoff, a visible failed queue, and
// single-flight execution if a second API process starts. A bare setInterval
// would give none of those, and the broker-down drill depends on all three.
import { Injectable, Logger, Module, type OnModuleInit } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { BullModule, InjectQueue, Processor, WorkerHost } from "@nestjs/bullmq";
import type { Queue } from "bullmq";
import { OUTBOX_QUEUE } from "../queues.ts";
import { KafkaAdmin } from "./kafka.admin.ts";
import { KafkaProducer } from "./kafka.producer.ts";
import { describeFailure, OutboxService } from "./outbox.service.ts";
import { parseTransport } from "./transport.ts";

@Processor(OUTBOX_QUEUE)
export class OutboxRelayProcessor extends WorkerHost {
  private readonly log = new Logger(OutboxRelayProcessor.name);

  constructor(
    private readonly outbox: OutboxService,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(): Promise<{ published: number }> {
    // TRANSPORT=direct writes Postgres at intake, so there is nothing to
    // relay — and a worker draining an outbox nobody filled would still
    // connect to a broker the test never started.
    if (parseTransport(this.config.get<string>("TRANSPORT")) === "direct")
      return { published: 0 };
    // OUTBOX_RELAY_ENABLED=false must stop the WORKER, not just the scheduler,
    // for the same reason INGEST_ENABLED does: schedulers live in Redis and
    // outlive the process that created them, so one left by an earlier run can
    // drive this worker in a process that never scheduled anything. A test
    // asserting "relay published exactly N" cannot share its outbox with a
    // timer, and lengthening the interval only makes the race rarer.
    if (this.config.get("OUTBOX_RELAY_ENABLED") === "false") return { published: 0 };
    try {
      const published = await this.outbox.relay();
      if (published > 0) this.log.log(`relayed ${published} event(s) to Kafka`);
      return { published };
    } catch (e) {
      // Rethrown as a described Error so BullMQ's failedReason is readable:
      // the failed queue is where bullmq_jobs_failed sends an operator, and a
      // blank reason there is a dead end. Whatever rejects — the pool's
      // connect (outside relay's own try), librdkafka's empty-message error
      // objects — arrives here.
      const failure = describeFailure(e);
      this.log.warn(`outbox relay failed: ${failure.message}`);
      throw failure;
    }
  }
}

@Injectable()
export class OutboxRelayScheduler implements OnModuleInit {
  private readonly log = new Logger(OutboxRelayScheduler.name);

  constructor(
    @InjectQueue(OUTBOX_QUEUE) private readonly queue: Queue,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (parseTransport(this.config.get<string>("TRANSPORT")) === "direct") return;
    if (this.config.get("OUTBOX_RELAY_ENABLED") === "false") {
      this.log.log("OUTBOX_RELAY_ENABLED=false — not scheduling the relay");
      return;
    }
    const everyMs = Number(this.config.get("OUTBOX_RELAY_INTERVAL_MS") ?? 1_000);
    try {
      // Fixed scheduler id: a restart REPLACES the schedule rather than
      // stacking a second one (schedulers live in Redis, not in this process).
      await this.queue.upsertJobScheduler(
        "outbox-relay",
        { every: everyMs },
        {
          name: "relay",
          opts: {
            removeOnComplete: 20,
            // Kept, not removed: "the broker was down" must be readable from
            // the failed queue afterwards, and bullmq_jobs_failed is the
            // alarm the obs board shows.
            removeOnFail: 100,
            attempts: 3,
            backoff: { type: "exponential", delay: 2_000 },
          },
        },
      );
    } catch (e) {
      this.log.warn(`could not schedule the outbox relay: ${(e as Error).message}`);
    }
  }
}

@Module({
  imports: [ConfigModule, BullModule.registerQueue({ name: OUTBOX_QUEUE })],
  providers: [KafkaAdmin, KafkaProducer, OutboxService, OutboxRelayProcessor, OutboxRelayScheduler],
  exports: [OutboxService, KafkaProducer, KafkaAdmin, BullModule],
})
export class PipelineModule {}
