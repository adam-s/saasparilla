"""Message handling and dead-lettering, without a broker.

The poll loop itself is drilled against the real Redpanda by
scripts/pipeline-drills.mjs; what is worth pinning here is the bookkeeping the
drills cannot see: which counter moves, and what a dead letter carries.
"""

from __future__ import annotations

import json
import time
from typing import Any

import psycopg
from confluent_kafka import TopicPartition

from scrubber.config import Config
from scrubber.consumer import ScrubberConsumer
from scrubber.metrics import event_to_pg_seconds
from scrubber.pipeline import Verdict


class FakeMessage:
    def __init__(
        self,
        value: bytes,
        key: bytes = b"k",
        partition: int = 2,
        offset: int = 41,
        headers: list[tuple[str, bytes]] | None = None,
    ):
        self._value, self._key, self._partition, self._offset = value, key, partition, offset
        self._headers = headers

    def headers(self) -> list[tuple[str, bytes]] | None:
        return self._headers

    def value(self) -> bytes:
        return self._value

    def key(self) -> bytes:
        return self._key

    def topic(self) -> str:
        return "usage-events"

    def partition(self) -> int:
        return self._partition

    def offset(self) -> int:
        return self._offset


class FakeProducer:
    def __init__(self) -> None:
        self.produced: list[dict[str, Any]] = []

    def produce(self, **kwargs: Any) -> None:
        self.produced.append(kwargs)

    def flush(self, _timeout: float) -> None:
        return None


class FakeStore:
    def __init__(self, raise_error: Exception | None = None) -> None:
        self.rows: list[tuple] = []
        self.raise_error = raise_error

    def upsert_event(self, *args: Any) -> bool:
        if self.raise_error is not None:
            raise self.raise_error
        self.rows.append(args)
        return True

    def close(self) -> None:
        return None


def build(store: FakeStore) -> tuple[ScrubberConsumer, FakeProducer]:
    consumer = ScrubberConsumer(Config(topic="usage-events"), store=store)  # type: ignore[arg-type]
    producer = FakeProducer()
    consumer._producer = producer  # type: ignore[assignment]
    return consumer, producer


GOOD = json.dumps(
    {
        "insertId": "evt-1",
        "type": "toolUsed",
        "occurredAt": "2026-08-12T17:00:00.000Z",
        "payload": {"session_id": "s"},
    }
).encode()


def test_a_stored_message_counts_as_processed_only() -> None:
    consumer, producer = build(FakeStore())
    assert consumer.handle(FakeMessage(GOOD)).verdict is Verdict.STORED
    assert (consumer.processed, consumer.dead_lettered) == (1, 0)
    assert producer.produced == []


def test_a_poison_message_counts_as_dead_lettered_only() -> None:
    # The two counters must not overlap: "processed 2, dead-lettered 1" cannot
    # be read if one of the two is inside the other.
    consumer, producer = build(FakeStore())
    assert consumer.handle(FakeMessage(b"<not json>")).verdict is Verdict.DEAD_LETTER
    assert (consumer.processed, consumer.dead_lettered) == (0, 1)
    assert len(producer.produced) == 1


def test_a_dead_letter_carries_provenance_and_the_original_bytes() -> None:
    consumer, producer = build(FakeStore())
    consumer.handle(FakeMessage(b"<not json>", key=b"sess-9", partition=2, offset=41))
    sent = producer.produced[0]
    assert sent["topic"] == "usage-events.dlt"
    assert sent["key"] == b"sess-9"  # the key is kept: a replay must re-key the same way
    assert sent["value"] == b"<not json>"  # never a "cleaned up" version of the bytes
    headers = dict(sent["headers"])
    assert headers["original_topic"] == b"usage-events"
    assert headers["original_partition"] == b"2"
    assert headers["original_offset"] == b"41"
    assert b"ValidationError" in headers["error"]


def test_a_retriable_failure_counts_as_neither_and_is_not_dead_lettered() -> None:
    consumer, producer = build(FakeStore(raise_error=psycopg.OperationalError("down")))
    assert consumer.handle(FakeMessage(GOOD)).verdict is Verdict.RETRY
    assert (consumer.processed, consumer.dead_lettered) == (0, 0)
    assert producer.produced == [], "a database outage must not fill the DLT"


def histogram_count() -> float:
    for metric in event_to_pg_seconds.collect():
        for sample in metric.samples:
            if sample.name.endswith("_count"):
                return sample.value
    return 0.0


def test_the_journey_is_timed_from_the_received_at_header() -> None:
    consumer, _ = build(FakeStore())
    before = histogram_count()
    consumer.handle(
        FakeMessage(GOOD, headers=[("received_at", str(int(time.time() * 1000) - 250).encode())])
    )
    assert histogram_count() == before + 1


def test_a_message_without_the_header_is_left_unmeasured() -> None:
    # Timing it from the consume would report a journey that started when it
    # ended — a p95 of ~0 for a pipeline nobody measured.
    consumer, _ = build(FakeStore())
    before = histogram_count()
    consumer.handle(FakeMessage(GOOD, headers=None))
    assert histogram_count() == before


def test_a_garbled_header_is_left_unmeasured() -> None:
    consumer, _ = build(FakeStore())
    before = histogram_count()
    consumer.handle(FakeMessage(GOOD, headers=[("received_at", b"not-a-number")]))
    assert histogram_count() == before


class SeekSpy:
    def __init__(self) -> None:
        self.seeked: list[object] = []

    def seek(self, partition: object) -> None:
        self.seeked.append(partition)


def test_rewind_seeks_a_topic_partition_not_the_message() -> None:
    # confluent_kafka's seek() takes a TopicPartition and RAISES on a Message,
    # which would turn "Postgres blinked" into a crashed consumer — the one
    # path the drills cannot see, because the message is never redelivered.
    spy = SeekSpy()
    ScrubberConsumer.rewind(spy, FakeMessage(GOOD, partition=2, offset=41))
    assert len(spy.seeked) == 1
    seeked = spy.seeked[0]
    assert isinstance(seeked, TopicPartition)
    assert (seeked.topic, seeked.partition, seeked.offset) == ("usage-events", 2, 41)
