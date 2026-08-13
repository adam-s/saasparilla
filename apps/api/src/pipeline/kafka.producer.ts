// The Kafka producer as a plain Nest provider.
//
// NOT @nestjs/microservices' Transport.KAFKA: that transport hardcodes
// kafkajs (unmaintained since 2023), retries every unhandled consumer
// exception forever — one poison message blocks its partition for good — and
// exposes no DLQ. Nest does the wiring and lifecycle here; librdkafka does
// Kafka. See docs/kafka.md.
import { Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { KafkaJS } from "@confluentinc/kafka-javascript";

export interface OutgoingMessage {
  key: string;
  value: string;
  headers?: Record<string, string>;
}

/** Bounds every broker interaction so a down broker fails the relay job
 * quickly instead of parking it: BullMQ's retry IS the backoff. */
const CONNECT_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 10_000;

@Injectable()
export class KafkaProducer implements OnApplicationShutdown {
  private readonly log = new Logger(KafkaProducer.name);
  private producer: KafkaJS.Producer | null = null;
  /** Single-flight: N concurrent publishes must share one connect attempt. */
  private connecting: Promise<KafkaJS.Producer> | null = null;

  constructor(private readonly config: ConfigService) {}

  get brokers(): string[] {
    return (this.config.get<string>("KAFKA_BROKERS") ?? "localhost:19092")
      .split(",")
      .map((b) => b.trim())
      .filter((b) => b !== "");
  }

  /**
   * Connect lazily, never at boot: the API must start and keep accepting
   * events with the broker down — that is the whole point of the outbox, and
   * a connect-on-boot would turn a broker outage into an API outage.
   */
  private async connect(): Promise<KafkaJS.Producer> {
    if (this.producer !== null) return this.producer;
    this.connecting ??= (async (): Promise<KafkaJS.Producer> => {
      const kafka = new KafkaJS.Kafka({
        kafkaJS: {
          brokers: this.brokers,
          clientId: "saasparilla-api",
          connectionTimeout: CONNECT_TIMEOUT_MS,
          requestTimeout: REQUEST_TIMEOUT_MS,
        },
      });
      const producer = kafka.producer({
        kafkaJS: {
          // acks=all + idempotence: librdkafka defaults enable.idempotence to
          // false, unlike the Java client since 3.0 (KIP-679). Without it a
          // retried produce can duplicate or reorder within a partition.
          acks: -1,
          idempotent: true,
          logLevel: KafkaJS.logLevel.WARN,
        },
      });
      await producer.connect();
      this.producer = producer;
      this.log.log(`kafka producer connected to ${this.brokers.join(",")}`);
      return producer;
    })().catch((e: unknown) => {
      this.connecting = null; // a failed attempt must not poison the next one
      throw e;
    });
    return this.connecting;
  }

  /**
   * One send per topic, awaited. A rejection may still have published some of
   * the batch — at-least-once is the contract, and the consumer's
   * `on conflict (insert_id) do nothing` is what makes the duplicate harmless.
   */
  async publish(topic: string, messages: OutgoingMessage[]): Promise<void> {
    if (messages.length === 0) return;
    const producer = await this.connect();
    await producer.send({
      topic,
      messages: messages.map((m) => ({ key: m.key, value: m.value, headers: m.headers })),
    });
  }

  async onApplicationShutdown(): Promise<void> {
    const producer = this.producer;
    this.producer = null;
    this.connecting = null;
    if (producer === null) return;
    // disconnect() flushes librdkafka's queue: a send() still awaiting its ack
    // during shutdown gets its chance to land instead of vanishing with the
    // process (its outbox row would be re-published anyway, but a clean flush
    // keeps shutdown from manufacturing duplicates).
    try {
      await producer.disconnect();
    } catch (e) {
      this.log.warn(`kafka producer disconnect failed: ${(e as Error).message}`);
    }
  }
}
