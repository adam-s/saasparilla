"""Postgres writes — the pipeline's exactly-once EFFECT.

Kafka's own exactly-once is Kafka-to-Kafka; the moment we write Postgres we
are outside it. So: at-least-once delivery plus an idempotent write, which is
what `on conflict (insert_id) do nothing` buys — the same unique index the
phase-2 dedup already needed.
"""

from __future__ import annotations

import json
from typing import Any

import psycopg


class Store:
    def __init__(self, database_url: str) -> None:
        self._url = database_url
        self._conn: psycopg.Connection | None = None

    def connect(self) -> psycopg.Connection:
        """Reconnects on demand: Postgres restarting is a retriable condition,
        and the consumer's answer to retriable is 'try again next poll'."""
        if self._conn is None or self._conn.closed:
            self._conn = psycopg.connect(self._url, autocommit=True)
        return self._conn

    def close(self) -> None:
        if self._conn is not None and not self._conn.closed:
            self._conn.close()
        self._conn = None

    def upsert_event(
        self,
        insert_id: str,
        event_type: str,
        payload: dict[str, Any],
        occurred_at: Any,
        redactions: int,
    ) -> bool:
        """@returns True when this insert_id was new (the row was written)."""
        with self.connect().cursor() as cur:
            cur.execute(
                """insert into events (insert_id, type, payload, occurred_at, redactions)
                   values (%s, %s, %s::jsonb, %s, %s)
                   on conflict (insert_id) do nothing
                   returning id""",
                (insert_id, event_type, json.dumps(payload), occurred_at, redactions),
            )
            return cur.fetchone() is not None
