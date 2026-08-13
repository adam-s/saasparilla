"""The poll loop: subscribe, process, dead-letter, commit.

Manual commits, always after the write. Auto-commit is a poll timer, and a
crash between "committed" and "written" silently converts at-least-once into
at-most-once — the one failure mode nothing downstream can detect.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable

from confluent_kafka import Consumer, KafkaError, KafkaException, Message, Producer, TopicPartition

from .config import Config
from .pipeline import Outcome, Verdict, process
from .store import Store

RETRY_BACKOFF_S = 1.0

log = logging.getLogger("scrubber")


def received_at_ms(message: Message) -> int | None:
    """The API's intake time, off the `received_at` header.

    Absent (a message produced by hand, or by an older API) means the journey
    has no known start, and an unmeasurable journey is left unmeasured rather
    than timed from the consume.
    """
    for key, value in message.headers() or []:
        if key == "received_at":
            try:
                return int(value)
            except (TypeError, ValueError):
                return None
    return None


class ScrubberConsumer:
    def __init__(self, config: Config, store: Store | None = None) -> None:
        self.config = config
        self.store = store or Store(config.database_url)
        self.running = False
        self.processed = 0
        self.dead_lettered = 0
        self._uncommitted = 0
        self._consumer: Consumer | None = None
        self._producer: Producer | None = None

    # -- wiring ----------------------------------------------------------
    def _build_consumer(self) -> Consumer:
        return Consumer(
            {
                "bootstrap.servers": self.config.brokers,
                "group.id": self.config.group_id,
                # earliest, not latest: a consumer that starts after the
                # producer must still see what it missed. Losing events to a
                # start-order race is exactly what the outbox prevents
                # upstream, and it would be silly to reintroduce it here.
                "auto.offset.reset": "earliest",
                "enable.auto.commit": False,
                "enable.partition.eof": False,
            }
        )

    def _build_producer(self) -> Producer:
        return Producer({"bootstrap.servers": self.config.brokers, "enable.idempotence": True})

    # -- dead letters ----------------------------------------------------
    def dead_letter(self, message: Message, reason: str) -> bool:
        """Provenance in headers, payload untouched: whoever debugs this needs
        to know which offset it came from and what the bytes were.

        @returns whether the DLT actually took it. The caller MUST NOT commit
        on False: the offset is the only remaining copy, and committing it
        would drop the message from both topics with nothing recording that it
        existed — the one hole in "zero loss, at-least-once end to end".
        """
        producer = self._producer or self._build_producer()
        self._producer = producer
        try:
            producer.produce(
                topic=self.config.dlt_topic,
                key=message.key(),
                value=message.value(),
                headers=[
                    ("original_topic", (message.topic() or "").encode()),
                    ("original_partition", str(message.partition()).encode()),
                    ("original_offset", str(message.offset()).encode()),
                    ("error", reason[:500].encode()),
                ],
            )
            # flush() returns messages STILL QUEUED after the timeout — a
            # non-zero return is a failed delivery, not a slow one.
            still_queued = producer.flush(10)
        except (BufferError, KafkaException) as e:
            log.warning("could not dead-letter offset %s: %s", message.offset(), e)
            return False
        if still_queued:
            log.warning(
                "dead-letter of offset %s did not land (%s still queued)",
                message.offset(),
                still_queued,
            )
            return False
        self.dead_lettered += 1
        log.warning("dead-lettered offset %s: %s", message.offset(), reason)
        return True

    # -- the loop --------------------------------------------------------
    def handle(self, message: Message) -> Outcome:
        """One message, counters included — the loop below only decides what to
        do with the offset, so this is the part a test can drive."""
        outcome = process(message.value(), self.store, received_at_ms(message))
        if outcome.verdict is Verdict.DEAD_LETTER:
            # A DLT that refused the message downgrades the verdict to RETRY:
            # the message is still poison, but the broker is the thing that
            # failed, and the offset must not advance past the only copy.
            if not self.dead_letter(message, outcome.error or "unclassified"):
                return Outcome(Verdict.RETRY, insert_id=outcome.insert_id, error=outcome.error)
        elif outcome.verdict is not Verdict.RETRY:
            # `processed` counts messages that reached the database. Dead
            # letters have their own counter and are NOT also counted here:
            # two numbers that overlap make "processed 2, dead-lettered 1"
            # unreadable on a health page.
            self.processed += 1
        return outcome

    @staticmethod
    def rewind(consumer: Consumer, message: Message) -> None:
        """Put the consume position back on this message so the next poll
        redelivers it.

        seek() takes a TopicPartition, NOT a Message — passing the message
        raises, which would turn "Postgres blinked" into a crashed consumer.
        """
        consumer.seek(TopicPartition(message.topic(), message.partition(), message.offset()))

    def run(self, should_stop: Callable[[], bool] | None = None) -> None:
        consumer = self._build_consumer()
        self._consumer = consumer
        consumer.subscribe([self.config.topic])
        self.running = True
        log.info("consuming %s as group %s", self.config.topic, self.config.group_id)
        try:
            while not (should_stop() if should_stop is not None else False):
                message = consumer.poll(self.config.poll_timeout_s)
                if message is None:
                    self._commit(consumer, force=True)
                    continue
                if message.error() is not None:
                    error = message.error()
                    if error is not None and error.code() == KafkaError._PARTITION_EOF:
                        continue
                    raise KafkaException(error)

                outcome = self.handle(message)
                if outcome.verdict is Verdict.RETRY:
                    # Do NOT commit and do NOT advance: seek back so the next
                    # poll re-delivers this offset. Backoff is a plain sleep —
                    # the partition is stalled on purpose, and a queue that
                    # keeps its order is worth more than one that keeps moving.
                    log.warning(
                        "retriable failure at offset %s: %s", message.offset(), outcome.error
                    )
                    self.store.close()
                    self.rewind(consumer, message)
                    time.sleep(RETRY_BACKOFF_S)
                    continue

                # A dead-lettered offset is committed like any other: it has
                # been handled, and leaving it uncommitted would replay the
                # same poison forever — the head-of-line block a DLT exists
                # to prevent.
                self._uncommitted += 1
                self._commit(consumer)
        finally:
            self.running = False
            try:
                self._commit(consumer, force=True)
            finally:
                consumer.close()
                self.store.close()
                if self._producer is not None:
                    self._producer.flush(10)

    def _commit(self, consumer: Consumer, force: bool = False) -> None:
        if self._uncommitted == 0:
            return
        if not force and self._uncommitted < self.config.commit_every:
            return
        consumer.commit(asynchronous=False)
        self._uncommitted = 0
