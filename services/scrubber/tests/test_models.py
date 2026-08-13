"""The topic contract's timestamp rule.

`occurred_at` lands in a `timestamptz` column. Pydantic parses a zone-less
string into a NAIVE datetime, which psycopg hands to Postgres for the database
session's zone to interpret — so without this rule the same message stores a
different instant depending on where the consumer's connection points. The
convention (no zone designator means UTC) is the one `reduce.py` states and the
API's `/events` grammar enforces; these cases pin it on the model that actually
feeds the write.
"""

from datetime import UTC, datetime

import pytest

from scrubber.models import UsageEvent


def event(occurred_at: str) -> UsageEvent:
    return UsageEvent(insertId="i", type="t", occurredAt=occurred_at, payload={})


@pytest.mark.parametrize(
    "raw",
    [
        "2026-08-12T17:00:00",
        "2026-08-12 17:00:00",
        "2026-08-12T17:00:00.000",
    ],
)
def test_zone_less_timestamps_are_utc(raw: str) -> None:
    parsed = event(raw).occurred_at
    assert parsed.tzinfo is not None, "a naive datetime reaches timestamptz ambiguously"
    assert parsed == datetime(2026, 8, 12, 17, 0, tzinfo=UTC)


def test_an_offset_timestamp_keeps_its_instant() -> None:
    # Not rewritten to UTC — the same moment either way. What matters is that
    # the value is aware, so Postgres is told which instant it is.
    parsed = event("2026-08-12T13:00:00-04:00").occurred_at
    assert parsed == datetime(2026, 8, 12, 17, 0, tzinfo=UTC)


def test_a_z_timestamp_is_unchanged() -> None:
    assert event("2026-08-12T17:00:00.000Z").occurred_at == datetime(2026, 8, 12, 17, 0, tzinfo=UTC)


def test_every_accepted_timestamp_is_aware() -> None:
    # The property, stated once: whatever the producer sends, nothing naive
    # gets past this model.
    for raw in ["2026-08-12T17:00:00Z", "2026-08-12T17:00:00", "2026-08-12", "2026-08-12 17:00:00"]:
        assert event(raw).occurred_at.tzinfo is not None, raw
