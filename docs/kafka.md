# Kafka — study track + hands-on exercise

Researched 2026-08-12 against primary sources (GitHub API, npm registry,
Apache/Confluent docs — same-day verification). Companion tracks:
[airbyte-dagster.md](airbyte-dagster.md), [kubernetes-flux.md](kubernetes-flux.md),
[ci.md](ci.md), [observability.md](observability.md).

## Client choice — the decision and the story behind it

**Use `@confluentinc/kafka-javascript`, wired manually as NestJS providers.**
Not the built-in `Transport.KAFKA`. The reasoning chain is itself interview
material:

- **kafkajs is unmaintained** (last functional release v2.2.4, Feb 2023;
  "looking for maintainers" open since Aug 2023; 61 open PRs; June-2026 bug
  reports with zero response). Say "unmaintained since 2023, not formally
  deprecated" — 3.4M weekly downloads are inertia, not health. Kafka 4.x
  compat is *contested*, not proven broken — frame it as accumulating risk.
- **`@nestjs/microservices` hardcodes kafkajs** (verified in source:
  `client-kafka.ts` does `require('kafkajs')`; nestjs/nest#13223 open since
  2024 — "no migration plans, write a custom transporter"). Its transport
  also: retries ALL unhandled event-handler exceptions by default (poison
  message ⇒ head-of-line blocks the partition forever), has no DLQ, no
  transactions surface.
- **`@confluentinc/kafka-javascript`** (v1.10, librdkafka 2.15, 829k
  weekly downloads, up 5.3× YoY): the default for new builds. KafkaJS-compat
  API exists; real gotchas if migrating: `eachBatch` batch size is always 1,
  `acks`/`compression` move to per-producer, no `autoCommitThreshold`.
  KIP-848 available but opt-in (`group.protocol: 'consumer'`).
- **`@platformatic/kafka`** (pure TS, no native addon, claims KIP-848 + EOS;
  145k downloads, up 27×) — the credible challenger; field reports of memory
  issues in staging make it "promising but younger." Being able to argue
  Confluent-native vs pure-TS both ways *is* the 2026 Node/Kafka debate.

NestJS shape: producer + consumer as providers with `OnModuleInit` /
`OnApplicationShutdown` lifecycle hooks, Nest DI for config — the framework
does wiring, the client does Kafka.

## Local broker — Redpanda, with eyes open

**Redpanda** (`redpandadata/redpanda`, `--mode dev-container --smp 1`) for
local dev: single binary, sub-second start, **Schema Registry (:18081) and
Console (:8080) built in** — no extra containers. Compose source:
`redpanda-data/redpanda-labs/docker-compose/single-broker/`.

Know the caveats: Redpanda lacks server-side KIP-890 (Kafka 4.x clients fall
back to the older transaction protocol) and has a documented
compaction-vs-transactions edge — **if practicing EOS specifically, use real
Apache Kafka KRaft** (`apache/kafka:4.3.x` single-node; the four
`*_REPLICATION_FACTOR: 1` overrides are mandatory or consumer groups
silently fail).

Traps: **never copy a `bitnami/kafka` compose** (catalog moved to
bitnamilegacy 2025-08, images dead — most pre-2025 tutorials are broken).
UI: `kafbat/kafka-ui` is the maintained fork; `provectus/kafka-ui` (12k★) is
dead since 2024 — same lesson as kafkajs: **stars are a lagging indicator;
check pushed_at**.

**The dual-listener trick** (the #1 local-Kafka failure and a fair interview
question): the broker advertises `redpanda-0:9092` to the Docker network and
`localhost:19092` to the host — a client must connect to the address list it
can actually route back to, because the *advertised* listener, not the
bootstrap address, is what it uses after metadata discovery.

## The saasparilla pipeline (phase 7) — the DEFAULT event path, not an option

Kafka is how `/hooks` and `/events` reach Postgres, mirroring **Span's
documented pipeline** (their security overview, verbatim: "Kafka decouples
receipt from inspection… ensuring every event is fully scanned by TruffleHog
before being written to storage"). Receipt → outbox → topic → **Python
scrubber** → Postgres. `TRANSPORT=direct` exists for unit tests only.

1. **Transactional outbox**: the intake write and an `outbox` row commit in
   one Postgres transaction (dual-write to Kafka is unsolvable; local
   transaction + at-least-once relay is the solution). The relay is a
   BullMQ job that polls (simple, explainable); name log-based CDC
   (Debezium on the WAL, or Postgres `pg_logical_emit_message()` for a
   table-less outbox) as the production answer and why polling is worse
   (out-of-insert-order commits can be skipped past a high-water mark;
   sustained DB load).
2. **Produce** to `usage-events`, **key = `session_id`** — the key is the
   only ordering guarantee Kafka gives, so it's the entity whose events must
   stay ordered. Never a random UUID.
3. **Consume in Python** (`services/scrubber`, confluent-kafka — the same
   librdkafka core as the TS producer; a cross-language pipeline is itself
   the Span shape: their privacy edge guardette is Python and their
   documented redaction layer is **Presidio**, a Python framework —
   `detect-secrets` is our TruffleHog-lite, Presidio the named NER
   scale-up):
   `enable.auto.commit=false`; **inspect before store** — strip body
   fields, `detect-secrets` over remaining strings, redact hits — then
   idempotent upsert (`ON CONFLICT (insert_id) DO NOTHING`, the phase-2
   dedup becomes the exactly-once mechanism) → commit batched, after
   processing.
4. **DLT**: classify errors retriable (broker down, 503 → retry with
   backoff) vs non-retriable (deserialization, schema violation → straight
   to `usage-events.dlt`, never retry); preserve original
   topic/partition/offset + exception in headers. Name the tradeoff
   unprompted: retry topics break per-key ordering.
5. Metrics into the [observability](observability.md) catalog: consumer lag,
   DLT depth, relay lag, `scrubber_redactions_total`.

## Interview one-liners (orthodox answers, 2026-current)

- **Partitioning**: ordering is per-partition only; key by the entity
  needing order; increasing partition count re-shuffles key→partition for
  in-flight keys, so over-provision up front. Hot key? Composite key
  (`user:bucket`) trades away strict per-user ordering, or accept the
  hotspot. Since 3.3 the null-key default is the strictly-uniform sticky
  partitioner (KIP-794 — the old one sent *more* to slower brokers).
- **Consumer groups**: parallelism ceiling = partition count; classic eager
  rebalance is a stop-the-world barrier (slow consumers evicted via
  `max.poll.interval.ms` → rebalance storms). **KIP-848** (GA, server-side
  default since Kafka 4.0): incremental, coordinator-side assignment, no
  global barrier — but clients still default `classic`; opt in via
  `group.protocol=consumer`. kafkajs never supported it. Bonus: **KIP-932
  share groups** (4.1 preview) decouple parallelism from partitions —
  naming it signals you read release notes. Static membership
  (`group.instance.id`) avoids rebalances on rolling restarts.
- **At-least-once vs exactly-once**: Kafka EOS (transactions +
  `read_committed`) is **Kafka→Kafka only** — the moment you write Postgres
  you're outside it. For read-Kafka-write-DB, exactly-once = at-least-once
  delivery + idempotent write, period. Free win: since 3.0 producers default
  `enable.idempotence=true, acks=all` (KIP-679) — **Java client only**;
  librdkafka-based clients (confluent JS and Python) still default it OFF,
  so ours sets it explicitly on both producers.
- **Offset commits**: commit after processing, never on poll timer —
  auto-commit converts at-least-once into at-most-once on crash. Batch the
  commits; the post-process-pre-commit crash window is exactly why the
  consumer must be idempotent. Retry-in-place gotcha (cost a real bug in
  M6): confluent-kafka's `seek()` takes a `TopicPartition` and RAISES on a
  `Message` — unit fakes can't catch it, only a run against the broker.
- **Outbox**: same-transaction outbox row + async relay turns the dual-write
  problem into local-transaction + at-least-once. CDC beats polling for the
  relay.
- **DLT**: retry topics for transient, DLT for permanent; headers carry
  provenance; the order-preserving variant (divert successors of in-flight
  retried keys) is real complexity — Confluent's four error-handling
  patterns post is the canon.
- **Schema registry**: expected conceptually — topic = long-lived API
  contract; compatibility modes (`BACKWARD` = new reads old, the default you
  want for consumer-first rollout; `FORWARD`; `FULL`); wire format = magic
  byte + 4-byte schema id + payload. For this project: "JSON, because
  producer and consumer are one codebase; a registry the moment a second
  team consumes the topic" — judgment, not ignorance. (Redpanda gives one
  free on :18081 for a demo.)
- **Compacted topics**: `cleanup.policy=compact` keeps ≥ the last value per
  key — the log becomes a table; null payload = tombstone (cleaned after
  `delete.retention.ms`); compacted offsets are **not dense** — valid
  positions remain, never assume contiguity. Ours: `usage-events` is
  time-retained delete; a derived `session-state` keyed by session would be
  compacted. Knowing which-is-which is the answer.

## Repos worth reading (verified; read, mostly don't install)

| repo | ★ / pushed | read it for |
| --- | --- | --- |
| Byndyusoft/nest-kafka | 27 / 2025-05 | best real NestJS+Kafka code: retry strategies, error-topic filter, retriable/non-retriable split. Peer-deps stop at Nest 10, built on kafkajs — **read, don't install** |
| eventicle/eventiclejs | 9 / 2026-07 | most pattern-complete TS: outbox→Kafka sender, idempotent consumer with processed-event store, saga engine |
| Zehelein/pg-transactional-outbox | 36 / 2026-05 | polling vs logical-replication relays implemented side by side |
| zhuravlevma/typescript-ddd-architecture | 170 / 2025-12 | NestJS outbox relay + compensating saga (transport is RabbitMQ; structure ports) |

Negative results worth repeating: **no official NestJS Kafka sample exists**
(all 36 `nestjs/nest` samples checked); `Sairyss/domain-driven-hexagon`
(14.8k★) contains zero Kafka/outbox code — the high-star recommendations are
mostly in-process `@nestjs/cqrs` sagas, not Kafka.

## Canonical reading

- Morling, **"Revisiting the Outbox Pattern"** (Decodable, 2024) — read
  before the 2019 Debezium original; answers the standard objections.
- Confluent, **"Error Handling Patterns for Apache Kafka Applications"** —
  the four DLQ patterns everything descends from.
- **Jack Vanlightly's blog** (2026 series on share groups, linger.ms,
  broker-visible vs client-local parallelism) — highest-signal current
  source.
- Kafka 4.0 release announcement (2025-03) — KRaft-only, KIP-848 GA,
  ZooKeeper gone. **KIP-1150 "diskless"**: accepted as a directional KIP
  2026-03, *not shipped* — know the trend, don't claim it ships.
- Cloudflare, "1 trillion inter-service messages" — the paved-road story;
  a platform team wrapping a client with opinionated defaults is literally
  the job.
