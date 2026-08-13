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
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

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
    """Daily TOTALS, straight from POST /query. One row per day.

    Deliberately not grouped by project, and this is the connector's most
    important design decision:

    `groupBy: project` labels each row with the project's leaf directory
    name and exposes no id (DECISIONS 2026-08-12 M3 — grouping is BY id,
    labelling is by name). Those names collide: 27 projects on the
    maintainer's machine are named "1", and 2026-07-14 alone returns 23
    rows sharing that label. A per-project stream here would therefore have
    NO primary key it could honestly declare — an earlier version keyed on
    (ts, project) and an `incremental_deduped_history` destination silently
    dropped 22 of 30 records for that day (53 of 168 sessions). Found by
    the M7 review.

    A connector must not claim a key its source cannot supply. Per-project
    analysis is served by the OTHER connector: `analytics.raw_sessions`
    carries real `project_id` values from the Postgres source.
    """

    primary_key = ["ts"]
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
                # A calendar day in the API's ANALYTICS timezone, which
                # `GET /metadata/features` publishes — NOT a UTC day. The
                # marts spell their own zone out in a `comment on column`
                # (migration 0005); this is the same statement, in the only
                # place a destination will read it.
                "ts": {"type": "string", "format": "date"},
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
        today = self._api_today()
        while begin <= today:
            yield {"start": begin.isoformat(), "end": begin.isoformat()}
            begin += SLICE

    def _api_today(self) -> date:
        """Today in the API's OWN calendar.

        The cursor is `ts`, a day label the API produced by bucketing in its
        analytics timezone. Bounding the slice loop with a UTC "today" compares
        two different calendars, and the failure is silent and permanent. With
        the API on America/New_York: at 05:00 UTC the API's day N already holds
        an hour of data, so a record for day N emits and the cursor jumps to N.
        Everything that happened 00:00-04:00 UTC belongs to the API's day N-1,
        which is now strictly below the cursor, and `stream_slices` begins at N
        and never revisits it — the local-evening tail of every day dropped,
        every day, permanently.

        Fetched rather than configured, because a zone the operator types is a
        second place to get it wrong. Raised rather than defaulted: a connector
        that cannot tell which calendar its day labels belong to cannot produce
        correct day labels, and the ELT acceptance script takes the same line —
        it refuses to compare rather than mis-compare.
        """
        response = requests.get(f"{self._api_url}/metadata/features", timeout=self._timeout)
        response.raise_for_status()
        timezone = response.json().get("timezone")
        if not isinstance(timezone, str) or not timezone:
            raise ValueError(
                "GET /metadata/features did not report a `timezone`. This stream's `ts` is a "
                "calendar day in the API's zone, so slicing without it would silently drop the "
                "tail of every day."
            )
        return datetime.now(ZoneInfo(timezone)).date()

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
                # No groupBy: see the class docstring. The API cannot supply a
                # project key, so this stream does not pretend to have one.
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
        rows = response.json().get("rows", [])
        # One row per day is the invariant this stream's primary key rests on.
        # If the API ever returns more (a groupBy creeping back in, a new
        # dimension), emitting them all under PK=[ts] would let a dedup
        # destination drop all but one — silently, which is exactly how the
        # earlier per-project version lost 22 of 30 records. Fail loudly.
        if len(rows) > 1:
            raise ValueError(
                f"/query returned {len(rows)} rows for {stream_slice['start']}; this stream "
                "keys on ts alone and cannot represent more than one row per day"
            )
        for row in rows:
            record = {
                "ts": row.get("ts"),
                # Metric ids carry dots; column names should not. Renamed
                # once, here, so every downstream consumer sees one spelling.
                "sessions_count": row.get("sessions.count"),
                "tokens_total": row.get("tokens.total"),
                "cost_estimated": row.get("cost.estimated"),
            }
            yield record
            # Advance only on a record actually emitted, so an empty day does
            # not move the cursor past itself within this slice. Note the
            # limit honestly: once a LATER day emits, the cursor passes the
            # empty day for good, and a day whose data arrives afterwards is
            # gone. Bounding that properly needs a lookback window; today the
            # ingest sweep runs every 30 s, so the exposure is seconds.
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
