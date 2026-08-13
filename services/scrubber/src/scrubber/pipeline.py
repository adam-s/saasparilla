"""What happens to one message — the part worth unit-testing on its own.

Split from the poll loop on purpose: `process` takes bytes and returns an
outcome, so every branch (good message, poison message, database down) is a
plain function call in a test instead of a broker fixture.
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any

import psycopg
from pydantic import ValidationError

from .metrics import observe_journey, record_redactions
from .models import UsageEvent
from .redact import redact_json
from .reduce import strip_bodies, strip_null_bytes
from .store import Store


class Verdict(StrEnum):
    STORED = "stored"
    DUPLICATE = "duplicate"
    # Replaying will fail the same way forever: the message is the problem.
    DEAD_LETTER = "dead_letter"
    # The dependency is the problem: keep the offset, try again next poll.
    RETRY = "retry"


@dataclass
class Outcome:
    verdict: Verdict
    insert_id: str | None = None
    redactions: int = 0
    counts: dict[str, int] = field(default_factory=dict)
    error: str | None = None


# Non-retriable by construction: a malformed payload cannot become well-formed
# on the next attempt. Everything else (Postgres down, connection reset) is
# retriable, because the message is fine and the world is not.
NON_RETRIABLE = (json.JSONDecodeError, ValidationError, UnicodeDecodeError, ValueError)

# The same split on the write side. DataError/IntegrityError are per-row data
# faults. ProgrammingError (an undefined column after a missed migration) is
# deliberately NOT here: it fails every message equally, and dead-lettering a
# whole topic because a migration is late is unrecoverable — parking the
# consumer is the recoverable failure.
DB_NON_RETRIABLE = (psycopg.errors.DataError, psycopg.errors.IntegrityError)


def process(raw: bytes, store: Store, received_at_ms: int | None = None) -> Outcome:
    """Inspect, then store. Never the other way round — that ordering is the
    entire reason this service sits between the topic and the database."""
    try:
        event = UsageEvent.model_validate_json(raw)
    except NON_RETRIABLE as e:
        return Outcome(Verdict.DEAD_LETTER, error=f"{type(e).__name__}: {e}")

    # 1. Bodies: dropped before anything else looks at the payload. Null bytes
    # go with them — Postgres jsonb cannot hold U+0000, and a message carrying
    # one would otherwise dead-letter for a reason the sender could not act on.
    payload: dict[str, Any] = strip_null_bytes(strip_bodies(event.payload))
    # 2. Secrets in what survives — titles, branch names, paths.
    payload, counts = redact_json(payload)
    redactions = sum(counts.values())

    try:
        stored = store.upsert_event(
            event.insert_id, event.type, payload, event.occurred_at, redactions
        )
    except DB_NON_RETRIABLE as e:
        # A value Postgres refuses is the message's fault, not the database's.
        return Outcome(
            Verdict.DEAD_LETTER, insert_id=event.insert_id, error=f"{type(e).__name__}: {e}"
        )
    except Exception as e:  # noqa: BLE001 — classified, then re-raised by the caller if unknown
        return Outcome(Verdict.RETRY, insert_id=event.insert_id, error=f"{type(e).__name__}: {e}")

    # Counted only after the write: the metric claims "this many secrets were
    # replaced in stored data", and a retry that never lands must not inflate
    # it. A duplicate is counted too — the redaction did run on this delivery.
    record_redactions(counts)
    # Only a row that was actually written: a duplicate's "journey" ended on
    # an earlier delivery, and timing it again would report the age of the
    # redelivery as pipeline latency.
    if stored and received_at_ms is not None:
        observe_journey(time.time() - received_at_ms / 1000)
    return Outcome(
        Verdict.STORED if stored else Verdict.DUPLICATE,
        insert_id=event.insert_id,
        redactions=redactions,
        counts=counts,
    )
