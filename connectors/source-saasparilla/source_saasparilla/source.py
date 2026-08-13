"""A real Airbyte source connector over saasparilla's own /query API.

Why this exists: Span maintains live forks of `airbyte`, `airbyte-python-cdk`
and `PyAirbyte` — writing a CDK connector IS the deployed-engineer job, and
doing it once against an API you own is the cheapest honest rehearsal. It is
also fully local: no credentials, no third-party rate limits, no PAT.

What it demonstrates, deliberately:

* the four protocol verbs (spec / check / discover / read) an Airbyte source
  must implement, and that `check` is a REAL round trip — a connector whose
  check only validates config shape is the connector that fails at 3am;
* an incremental stream with a cursor (`ts`), so a second sync re-reads only
  the days after the last one instead of the whole history;
* a schema declared in JSON Schema, which is the contract the destination
  and every downstream mart depend on.

The API it reads is documented in docs/product/03-api.md; the metric ids come
from `/metadata/metrics`, so this connector cannot drift from the catalog
without `check` failing.
"""

from collections.abc import Iterable, Mapping, MutableMapping
from datetime import UTC, date, datetime, timedelta
from typing import Any

import requests
from airbyte_cdk.models import SyncMode
from airbyte_cdk.sources import AbstractSource
from airbyte_cdk.sources.streams import Stream
from airbyte_cdk.sources.streams.core import IncrementalMixin

# One day per slice: the /query API pages by cursor and caps `limit` at 500,
# so a slice per day keeps every request inside one page and makes a failed
# sync resumable at day granularity rather than "start again".
SLICE = timedelta(days=1)


class DailyUsage(Stream, IncrementalMixin):
    """Per-day, per-project usage, straight from POST /query.

    Cursor is the bucket date. Incremental append+dedup downstream keys on
    (ts, project) — the same shape the Postgres source uses, so the two
    connectors land comparably.
    """

    primary_key = ["ts", "project"]
    cursor_field = "ts"

    def __init__(self, api_url: str, start_date: str, timeout: int = 30) -> None:
        super().__init__()
        self._api_url = api_url.rstrip("/")
        self._start_date = start_date
        self._timeout = timeout
        self._state: MutableMapping[str, Any] = {}

    @property
    def name(self) -> str:
        return "daily_usage"

    @property
    def state(self) -> MutableMapping[str, Any]:
        return self._state

    @state.setter
    def state(self, value: MutableMapping[str, Any]) -> None:
        self._state = value

    def get_json_schema(self) -> Mapping[str, Any]:
        return {
            "$schema": "http://json-schema.org/draft-07/schema#",
            "type": "object",
            "additionalProperties": True,
            "properties": {
                "ts": {"type": "string", "format": "date"},
                "project": {
                    "type": ["string", "null"],
                    "description": (
                        "Display LABEL, not the project id: /query groups by id and labels "
                        "rows with the leaf directory name, and leaf names collide (27 "
                        "projects on the maintainer's machine are named '1'). Do not join "
                        "on this — it is for reading, not for keys."
                    ),
                },
                "sessions_count": {"type": ["number", "null"]},
                "tokens_total": {"type": ["number", "null"]},
                "cost_estimated": {"type": ["number", "null"]},
            },
        }

    def stream_slices(
        self,
        *,
        sync_mode: SyncMode = SyncMode.full_refresh,
        cursor_field: list[str] | None = None,
        stream_state: Mapping[str, Any] | None = None,
    ) -> Iterable[Mapping[str, Any] | None]:
        """One slice per day, from the state's cursor (or the configured
        start) through today. Resuming from the cursor is the whole point of
        the cursor; re-reading it INCLUSIVELY is deliberate — a day is not
        final until it is over, and re-reading one day is cheap."""
        state_cursor = (stream_state or self._state).get(self.cursor_field)
        begin = date.fromisoformat(state_cursor or self._start_date)
        today = datetime.now(UTC).date()
        while begin <= today:
            yield {"start": begin.isoformat(), "end": begin.isoformat()}
            begin += SLICE

    def read_records(
        self,
        sync_mode: SyncMode,
        cursor_field: list[str] | None = None,
        stream_slice: Mapping[str, Any] | None = None,
        stream_state: Mapping[str, Any] | None = None,
    ) -> Iterable[Mapping[str, Any]]:
        if stream_slice is None:
            return
        response = requests.post(
            f"{self._api_url}/query",
            json={
                "metrics": ["sessions.count", "tokens.total", "cost.estimated"],
                "groupBy": "project",
                "timeDimension": {
                    "granularity": "day",
                    "start": stream_slice["start"],
                    "end": stream_slice["end"],
                },
                "limit": 500,
            },
            timeout=self._timeout,
        )
        response.raise_for_status()
        for row in response.json().get("rows", []):
            record = {
                "ts": row.get("ts"),
                "project": row.get("group"),
                # Metric ids carry dots; column names should not. Renamed
                # once, here, so every downstream consumer sees one spelling.
                "sessions_count": row.get("sessions.count"),
                "tokens_total": row.get("tokens.total"),
                "cost_estimated": row.get("cost.estimated"),
            }
            yield record
            # Advance only on a record actually emitted: moving the cursor
            # for an empty day would skip a day that simply had not been
            # ingested yet when the sync ran.
            if record["ts"] is not None:
                self._state = {
                    self.cursor_field: max(self._state.get(self.cursor_field, ""), record["ts"])
                }


class SourceSaasparilla(AbstractSource):
    def check_connection(self, logger: Any, config: Mapping[str, Any]) -> tuple[bool, Any]:
        """A REAL round trip, not a config-shape check.

        It asks /metadata/metrics for the catalog and confirms the metric ids
        this connector reads still exist — so a renamed metric fails `check`
        with a readable message instead of syncing empty columns forever.
        """
        api_url = str(config["api_url"]).rstrip("/")
        try:
            response = requests.get(
                f"{api_url}/metadata/metrics", timeout=int(config.get("timeout", 30))
            )
            response.raise_for_status()
        except requests.RequestException as error:
            return False, f"could not reach {api_url}: {error}"

        available = {metric.get("id") for metric in response.json().get("metrics", [])}
        required = {"sessions.count", "tokens.total", "cost.estimated"}
        missing = required - available
        if missing:
            return (
                False,
                f"the API no longer publishes {sorted(missing)} — this connector reads them",
            )
        return True, None

    def streams(self, config: Mapping[str, Any]) -> list[Stream]:
        return [
            DailyUsage(
                api_url=str(config["api_url"]),
                start_date=str(config["start_date"]),
                timeout=int(config.get("timeout", 30)),
            )
        ]
