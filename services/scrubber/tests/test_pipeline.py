"""Per-message behaviour, with a fake store — every branch without a broker."""

from __future__ import annotations

import json
from typing import Any

import psycopg
import pytest

from scrubber.metrics import redactions_total
from scrubber.pipeline import Verdict, process


class FakeStore:
    """Records what would be written; can be told to fail either way."""

    def __init__(self, raise_error: Exception | None = None, duplicate: bool = False) -> None:
        self.rows: list[dict[str, Any]] = []
        self.raise_error = raise_error
        self.duplicate = duplicate
        self.closed = 0

    def upsert_event(self, insert_id, event_type, payload, occurred_at, redactions) -> bool:  # noqa: ANN001
        if self.raise_error is not None:
            raise self.raise_error
        self.rows.append(
            {
                "insert_id": insert_id,
                "type": event_type,
                "payload": payload,
                "occurred_at": occurred_at,
                "redactions": redactions,
            }
        )
        return not self.duplicate

    def close(self) -> None:
        self.closed += 1


def message(**overrides: Any) -> bytes:
    body = {
        "insertId": "evt-1",
        "type": "toolUsed",
        "occurredAt": "2026-08-12T17:00:00.000Z",
        "payload": {"session_id": "sess-1", "title": "wire up billing"},
    }
    body.update(overrides)
    return json.dumps(body).encode()


def counter_value(secret_type: str) -> float:
    return redactions_total.labels(secret_type=secret_type)._value.get()


def test_a_clean_event_is_stored_untouched() -> None:
    store = FakeStore()
    outcome = process(message(), store)
    assert outcome.verdict is Verdict.STORED
    assert outcome.redactions == 0
    assert store.rows[0]["payload"] == {"session_id": "sess-1", "title": "wire up billing"}


def test_bodies_never_reach_the_store() -> None:
    store = FakeStore()
    outcome = process(
        message(payload={"session_id": "s", "tool_input": {"content": "SECRET BODY"}}), store
    )
    assert outcome.verdict is Verdict.STORED
    assert json.dumps(store.rows[0]["payload"]).find("SECRET BODY") == -1
    assert store.rows[0]["payload"] == {"session_id": "s"}


def test_the_flagship_a_seeded_aws_key_is_stored_redacted_and_counted() -> None:
    store = FakeStore()
    before = counter_value("aws-key")
    outcome = process(
        message(payload={"session_id": "s", "title": "leak AKIAIOSFODNN7EXAMPLE here"}), store
    )
    assert outcome.verdict is Verdict.STORED
    assert store.rows[0]["payload"]["title"] == "leak [REDACTED:aws-key] here"
    assert store.rows[0]["redactions"] == 1
    assert counter_value("aws-key") == before + 1


def test_a_duplicate_is_not_an_error() -> None:
    store = FakeStore(duplicate=True)
    assert process(message(), store).verdict is Verdict.DUPLICATE


@pytest.mark.parametrize(
    ("name", "raw"),
    [
        ("not json at all", b"<html>nope</html>"),
        ("json but not an object", b"[1, 2, 3]"),
        (
            "missing insertId",
            json.dumps({"type": "t", "occurredAt": "2026-01-01T00:00:00Z"}).encode(),
        ),
        ("empty insertId", message(insertId="")),
        ("occurredAt is not a time", message(occurredAt="never")),
        ("an unknown top-level field", json.dumps({**json.loads(message()), "extra": 1}).encode()),
    ],
)
def test_poison_messages_go_to_the_dead_letter_topic(name: str, raw: bytes) -> None:
    store = FakeStore()
    outcome = process(raw, store)
    assert outcome.verdict is Verdict.DEAD_LETTER, name
    assert outcome.error, "a dead letter must carry its reason"
    assert store.rows == [], "nothing may be stored from a poison message"


def test_postgres_down_is_retriable_not_a_dead_letter() -> None:
    store = FakeStore(raise_error=psycopg.OperationalError("connection refused"))
    outcome = process(message(), store)
    assert outcome.verdict is Verdict.RETRY
    assert "OperationalError" in (outcome.error or "")


def test_a_data_error_is_the_messages_fault() -> None:
    store = FakeStore(raise_error=psycopg.errors.DataError("value too long"))
    assert process(message(), store).verdict is Verdict.DEAD_LETTER


def test_a_missing_column_parks_the_consumer_rather_than_draining_the_topic() -> None:
    # A late migration fails every message equally; dead-lettering the whole
    # topic would be unrecoverable, so ProgrammingError is retriable.
    store = FakeStore(raise_error=psycopg.errors.UndefinedColumn("no column redactions"))
    assert process(message(), store).verdict is Verdict.RETRY


def test_a_retry_does_not_move_the_redaction_counter() -> None:
    before = counter_value("aws-key")
    store = FakeStore(raise_error=psycopg.OperationalError("down"))
    process(message(payload={"title": "AKIAIOSFODNN7EXAMPLE"}), store)
    assert counter_value("aws-key") == before


def test_null_bytes_are_stripped_at_the_storage_boundary() -> None:
    # Postgres jsonb cannot hold U+0000. Letting it through would dead-letter
    # the message for a reason its sender could not act on.
    store = FakeStore()
    outcome = process(message(payload={"title": "we\u0000ird", "session_id": "s"}), store)
    assert outcome.verdict is Verdict.STORED
    assert store.rows[0]["payload"]["title"] == "weird"
