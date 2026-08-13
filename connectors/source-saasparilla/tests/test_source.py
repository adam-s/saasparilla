"""The connector's contract, without a network.

`check` is exercised against a stubbed API rather than a live one so the
failure paths — unreachable, and a metric that no longer exists — are
testable at all. The live round trip is proven by the CLI verbs in
gates/M7.txt; these pin the behaviour those runs cannot force.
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


def test_slices_start_at_the_configured_date_when_there_is_no_state() -> None:
    slices = list(stream().stream_slices(stream_state={}))
    assert slices[0] == {"start": "2026-07-19", "end": "2026-07-19"}


def test_slices_resume_from_the_cursor_and_re_read_it() -> None:
    # Inclusive on purpose: a day is not final until it is over, and
    # re-reading one day is cheaper than missing the tail of it.
    slices = list(stream().stream_slices(stream_state={"ts": "2026-08-01"}))
    assert slices[0] == {"start": "2026-08-01", "end": "2026-08-01"}


def test_read_maps_metric_ids_to_column_names(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        requests,
        "post",
        lambda url, **kw: FakeResponse(
            {
                "rows": [
                    {
                        "ts": "2026-07-19",
                        "group": "demo",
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
        {
            "ts": "2026-07-19",
            "project": "demo",
            "sessions_count": 3,
            "tokens_total": 100,
            "cost_estimated": 1.5,
        }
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
