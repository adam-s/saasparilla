"""The connector's contract, without a network.

`check` is exercised against a stubbed API rather than a live one so the
failure paths — unreachable, and a metric that no longer exists — are
testable at all. The live round trip is proven by
`scripts/airbyte-register-connector.mjs`, which runs the connector's own
check inside the cluster and fails if it does not succeed; these pin the
behaviour that run cannot force.
"""

import logging
from typing import Any

import pytest
import requests

from source_saasparilla import DailyUsage, SourceSaasparilla

CONFIG = {"api_url": "http://api.test", "start_date": "2026-07-19", "timeout": 5}
LOGGER = logging.getLogger("test")


class FakeResponse:
    def __init__(self, payload: Any, status: int = 200) -> None:
        self._payload = payload
        self.status_code = status

    def json(self) -> Any:
        return self._payload

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code}")


CATALOG_OK = {
    "metrics": [
        {"id": "sessions.count"},
        {"id": "tokens.total"},
        {"id": "cost.estimated"},
        {"id": "focus.time"},
    ]
}


def test_spec_declares_what_it_needs() -> None:
    spec = SourceSaasparilla().spec(LOGGER)
    assert spec.connectionSpecification["required"] == ["api_url", "start_date"]


def test_discover_publishes_an_incremental_stream_with_a_cursor() -> None:
    catalog = SourceSaasparilla().discover(LOGGER, CONFIG)
    stream = catalog.streams[0]
    assert stream.name == "daily_usage"
    assert "incremental" in [mode.value for mode in stream.supported_sync_modes]
    assert stream.default_cursor_field == ["ts"]


def test_check_makes_a_real_round_trip(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = {}

    def fake_get(url: str, **kwargs: Any) -> FakeResponse:
        seen["url"] = url
        return FakeResponse(CATALOG_OK)

    monkeypatch.setattr(requests, "get", fake_get)
    ok, error = SourceSaasparilla().check_connection(LOGGER, CONFIG)
    assert (ok, error) == (True, None)
    # Not a config-shape check: it asked the API something.
    assert seen["url"] == "http://api.test/metadata/metrics"


def test_check_fails_when_the_api_is_unreachable(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(url: str, **kwargs: Any) -> FakeResponse:
        raise requests.ConnectionError("connection refused")

    monkeypatch.setattr(requests, "get", refuse)
    ok, error = SourceSaasparilla().check_connection(LOGGER, CONFIG)
    assert ok is False
    assert "could not reach" in error


def test_check_fails_when_a_metric_this_connector_reads_disappears(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The failure mode this exists for: a renamed metric would otherwise sync
    # a column of nulls forever, and nothing downstream would say why.
    monkeypatch.setattr(
        requests, "get", lambda url, **kw: FakeResponse({"metrics": [{"id": "sessions.count"}]})
    )
    ok, error = SourceSaasparilla().check_connection(LOGGER, CONFIG)
    assert ok is False
    assert "cost.estimated" in error and "tokens.total" in error


def stream() -> DailyUsage:
    return DailyUsage(api_url="http://api.test", start_date="2026-07-19")


def serve_timezone(monkeypatch: pytest.MonkeyPatch, timezone: str | None) -> None:
    """Stub GET /metadata/features. The slice loop's upper bound is today in the
    API's OWN calendar, so every slice test has to say which calendar that is."""
    body = {"llm": False, "llmProvider": "none"}
    if timezone is not None:
        body["timezone"] = timezone
    monkeypatch.setattr(requests, "get", lambda url, **kwargs: FakeResponse(body))


def test_slices_start_at_the_configured_date_when_there_is_no_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    serve_timezone(monkeypatch, "UTC")
    slices = list(stream().stream_slices(stream_state={}))
    assert slices[0] == {"start": "2026-07-19", "end": "2026-07-19"}


def test_slices_resume_from_the_cursor_and_re_read_it(monkeypatch: pytest.MonkeyPatch) -> None:
    # Inclusive on purpose: a day is not final until it is over, and
    # re-reading one day is cheaper than missing the tail of it.
    serve_timezone(monkeypatch, "UTC")
    slices = list(stream().stream_slices(stream_state={"ts": "2026-08-01"}))
    assert slices[0] == {"start": "2026-08-01", "end": "2026-08-01"}


def test_slices_end_on_the_APIs_today_not_UTCs(monkeypatch: pytest.MonkeyPatch) -> None:
    """The upper bound was never exercised before, in any timezone.

    `ts` is a day label the API produced in its own zone. Bounding the loop with
    a UTC "today" compares two calendars, and once a later day emits the earlier
    one falls below the cursor and is never revisited — the tail of every day,
    dropped permanently. Asserted as an inequality between two zones so it
    cannot pass by agreeing with the runner's clock.
    """
    from datetime import datetime
    from zoneinfo import ZoneInfo

    last = {}
    for zone in ("Pacific/Kiritimati", "Pacific/Niue"):  # UTC+14 and UTC-11
        serve_timezone(monkeypatch, zone)
        slices = list(stream().stream_slices(stream_state={"ts": "2026-07-19"}))
        last[zone] = slices[-1]["end"]
        # The loop stops on the API's today in that zone, whatever UTC says.
        assert last[zone] == datetime.now(ZoneInfo(zone)).date().isoformat()

    # 25 hours apart: these two zones are never on the same calendar day, so a
    # UTC-bounded loop cannot satisfy both.
    assert last["Pacific/Kiritimati"] != last["Pacific/Niue"]


def test_slicing_refuses_to_guess_the_calendar(monkeypatch: pytest.MonkeyPatch) -> None:
    # An API that does not publish its zone leaves the day labels unattributable.
    # Defaulting to UTC here would be the silent-drop bug with extra steps.
    serve_timezone(monkeypatch, None)
    with pytest.raises(ValueError, match="timezone"):
        list(stream().stream_slices(stream_state={}))


def test_read_maps_metric_ids_to_column_names(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        requests,
        "post",
        lambda url, **kw: FakeResponse(
            {
                "rows": [
                    {
                        "ts": "2026-07-19",
                        "sessions.count": 3,
                        "tokens.total": 100,
                        "cost.estimated": 1.5,
                    }
                ]
            }
        ),
    )
    subject = stream()
    records = list(
        subject.read_records(
            sync_mode="incremental", stream_slice={"start": "2026-07-19", "end": "2026-07-19"}
        )
    )
    assert records == [
        {"ts": "2026-07-19", "sessions_count": 3, "tokens_total": 100, "cost_estimated": 1.5}
    ]
    assert subject.state == {"ts": "2026-07-19"}


def test_an_empty_day_does_not_advance_the_cursor(monkeypatch: pytest.MonkeyPatch) -> None:
    # Advancing past a day that returned nothing would skip it permanently if
    # the reason was "not ingested yet" rather than "no work happened".
    monkeypatch.setattr(requests, "post", lambda url, **kw: FakeResponse({"rows": []}))
    subject = stream()
    subject.state = {"ts": "2026-07-19"}
    assert (
        list(subject.read_records(sync_mode="incremental", stream_slice={"start": "x", "end": "x"}))
        == []
    )
    assert subject.state == {"ts": "2026-07-19"}


def test_a_failed_request_raises_rather_than_syncing_silence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(requests, "post", lambda url, **kw: FakeResponse({}, status=500))
    with pytest.raises(requests.HTTPError):
        list(
            stream().read_records(sync_mode="full_refresh", stream_slice={"start": "x", "end": "x"})
        )


def test_every_record_in_a_slice_has_a_distinct_primary_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The defect the M7 review found, pinned.

    An earlier version grouped by project and keyed on (ts, project). /query
    labels rows with the leaf directory name and 27 projects here are named
    "1", so a dedup destination dropped 22 of 30 records for 2026-07-14. A
    connector must never emit two records in one slice that share its
    declared primary key.
    """
    monkeypatch.setattr(
        requests,
        "post",
        lambda url, **kw: FakeResponse(
            # What a grouped query returns: several rows, same day, same label.
            {
                "rows": [
                    {"ts": "2026-07-14", "group": "1", "sessions.count": 2},
                    {"ts": "2026-07-14", "group": "1", "sessions.count": 3},
                    {"ts": "2026-07-14", "group": "1", "sessions.count": 5},
                ]
            }
        ),
    )
    # Loud, not lossy: the stream refuses rather than emitting three records
    # a dedup destination would collapse into one.
    with pytest.raises(ValueError, match="cannot represent more than one row per day"):
        list(
            stream().read_records(
                sync_mode="incremental", stream_slice={"start": "2026-07-14", "end": "2026-07-14"}
            )
        )


def test_the_request_does_not_group_by_a_dimension_it_cannot_key_on(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent = {}

    def capture(url: str, **kwargs: Any) -> FakeResponse:
        sent.update(kwargs.get("json", {}))
        return FakeResponse({"rows": []})

    monkeypatch.setattr(requests, "post", capture)
    list(stream().read_records(sync_mode="full_refresh", stream_slice={"start": "a", "end": "a"}))
    assert "groupBy" not in sent


def test_a_normal_day_yields_exactly_one_record_with_a_unique_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        requests,
        "post",
        lambda url, **kw: FakeResponse({"rows": [{"ts": "2026-07-14", "sessions.count": 10}]}),
    )
    records = list(
        stream().read_records(sync_mode="incremental", stream_slice={"start": "a", "end": "a"})
    )
    keys = [tuple(record[field] for field in DailyUsage.primary_key) for record in records]
    assert len(keys) == len(set(keys)) == 1
