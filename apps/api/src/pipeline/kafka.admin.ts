// Consumer lag and dead-letter depth, read from the broker's admin API.
//
// Lag is (head − committed) summed over partitions. It is computed here, in
// the API, precisely because the interesting case is a scrubber that ISN'T
// running: a lag metric exported by the consumer itself vanishes exactly when
// the consumer does, and a missing series raises no alarm.
import { Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { KafkaJS } from "@confluentinc/kafka-javascript";
import type { KafkaSample } from "../common/metrics/registry.ts";
import { dltTopic, TOPIC_EVENTS } from "./transport.ts";

/** Two gauges collect per scrape and Prometheus may scrape often; one broker
 * round trip serves both within this window. */
const CACHE_MS = 2_000;

/** librdkafka reports "no committed offset" as a negative sentinel. */
const NO_COMMITTED_OFFSET = -1;

@Injectable()
export class KafkaAdmin implements OnApplicationShutdown {
  private readonly log = new Logger(KafkaAdmin.name);
  private admin: KafkaJS.Admin | null = null;
  private connecting: Promise<KafkaJS.Admin> | null = null;
  private cached: { at: number; sample: KafkaSample } | null = null;
  private inFlight: Promise<KafkaSample> | null = null;

  constructor(private readonly config: ConfigService) {}

  private get brokers(): string[] {
    return (this.config.get<string>("KAFKA_BROKERS") ?? "localhost:19092").split(",");
  }
  private get topic(): string {
    return this.config.get<string>("KAFKA_TOPIC_EVENTS") ?? TOPIC_EVENTS;
  }
  private get groupId(): string {
    return this.config.get<string>("KAFKA_GROUP_ID") ?? "scrubber";
  }

  private async connect(): Promise<KafkaJS.Admin> {
    if (this.admin !== null) return this.admin;
    this.connecting ??= (async (): Promise<KafkaJS.Admin> => {
      const kafka = new KafkaJS.Kafka({
        kafkaJS: {
          brokers: this.brokers,
          clientId: "saasparilla-api-admin",
          connectionTimeout: 5_000,
          requestTimeout: 10_000,
        },
      });
      const admin = kafka.admin();
      await admin.connect();
      this.admin = admin;
      return admin;
    })().catch((e: unknown) => {
      this.connecting = null;
      throw e;
    });
    return this.connecting;
  }

  async sample(): Promise<KafkaSample> {
    const now = Date.now();
    if (this.cached !== null && now - this.cached.at < CACHE_MS) return this.cached.sample;
    // Single-flight: both gauges collect in the same scrape, and two
    // concurrent admin calls would double the broker traffic for one answer.
    this.inFlight ??= this.read().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async read(): Promise<KafkaSample> {
    const admin = await this.connect();
    const [heads, committed, dltOffsets] = await Promise.all([
      admin.fetchTopicOffsets(this.topic),
      admin.fetchOffsets({ groupId: this.groupId, topics: [this.topic] }),
      admin.fetchTopicOffsets(dltTopic(this.topic)).catch(() => []),
    ]);

    const committedByPartition = new Map<number, number>();
    for (const topic of committed)
      for (const partition of topic.partitions)
        committedByPartition.set(partition.partition, Number(partition.offset));

    let lag = 0;
    for (const head of heads) {
      const high = Number(head.high);
      const low = Number(head.low);
      const at = committedByPartition.get(head.partition);
      // No committed offset yet ⇒ the group owes the whole retained partition,
      // not zero. Reading the sentinel as an offset would report a NEGATIVE
      // lag the moment a fresh group appears.
      lag += at === undefined || at <= NO_COMMITTED_OFFSET ? high - low : Math.max(0, high - at);
    }

    // Depth, not offset: a retention-expired DLT must not read as full.
    const dltDepth = dltOffsets.reduce((sum, p) => sum + (Number(p.high) - Number(p.low)), 0);

    const sample: KafkaSample = { lagByTopic: { [this.topic]: lag }, dltDepth };
    this.cached = { at: Date.now(), sample };
    return sample;
  }

  async onApplicationShutdown(): Promise<void> {
    const admin = this.admin;
    this.admin = null;
    this.connecting = null;
    if (admin === null) return;
    try {
      await admin.disconnect();
    } catch (e) {
      this.log.warn(`kafka admin disconnect failed: ${(e as Error).message}`);
    }
  }
}
