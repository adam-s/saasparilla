"""The topic's schema, as Pydantic v2 models.

The topic is a contract, and this file is where it is written down. There is
no schema registry: producer and consumer are one codebase, so JSON plus a
strict model is the honest trade — the registry earns its place the moment a
second team consumes `usage-events`.

A message that does not satisfy this model is NOT retriable: replaying it
produces the same failure forever, which is what a dead-letter topic exists
for.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator


class UsageEvent(BaseModel):
    """One event as the API's outbox publishes it."""

    # extra="forbid": an unknown top-level field means the producer changed
    # and this consumer has not been taught the change. Failing loudly into
    # the DLT beats storing a shape nobody has looked at.
    model_config = ConfigDict(extra="forbid")

    insert_id: str = Field(alias="insertId", min_length=1)
    type: str = Field(min_length=1)
    occurred_at: datetime = Field(alias="occurredAt")
    payload: dict[str, Any]

    @field_validator("occurred_at")
    @classmethod
    def aware_utc(cls, value: datetime) -> datetime:
        """A timestamp with no zone designator is UTC.

        Pydantic parses `2026-08-12T17:00:00` (and a bare date) into a NAIVE
        datetime, which psycopg then hands to a `timestamptz` column for the
        DATABASE SESSION's zone to interpret — so the same message would land
        at a different instant depending on where the consumer's connection
        happened to be pointed. `reduce.py:_parse_iso` already states this
        convention, but that function is explicitly not on the consume path;
        this model is. Same rule, now on the model that actually feeds the
        write, and the same rule the API's `/events` grammar enforces.
        """
        return value if value.tzinfo is not None else value.replace(tzinfo=UTC)

    @field_validator("insert_id", "type")
    @classmethod
    def no_null_bytes(cls, value: str) -> str:
        # Postgres text cannot hold U+0000; the API strips these at intake, so
        # one arriving here means the message did not come from the API.
        return value.replace("\x00", "")
