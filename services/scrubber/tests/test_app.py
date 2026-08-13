"""The HTTP surface: what an orchestrator and Prometheus see."""

from __future__ import annotations

import sys

from fastapi.testclient import TestClient

from scrubber.app import create_app
from scrubber.config import Config
from scrubber.consumer import ScrubberConsumer
from scrubber.metrics import initialize
from scrubber.redact import PATTERNS

SECRET_TYPES = sorted({p.secret_type for p in PATTERNS})


def client(running: bool) -> TestClient:
    consumer = ScrubberConsumer(Config(), store=object())  # type: ignore[arg-type]
    consumer.running = running
    return TestClient(create_app(consumer), raise_server_exceptions=False)


def test_healthz_is_503_while_the_consumer_is_not_consuming() -> None:
    # A probe that answers 200 because the web thread is alive, while the poll
    # loop is dead, is a liveness check that lies.
    response = client(running=False).get("/healthz")
    assert response.status_code == 503
    assert response.json()["consuming"] is False


def test_healthz_is_200_while_consuming() -> None:
    response = client(running=True).get("/healthz")
    assert response.status_code == 200
    assert response.json() == {"consuming": True, "processed": 0, "deadLettered": 0}


def test_metrics_exposes_a_zero_series_for_every_detector() -> None:
    initialize(SECRET_TYPES)
    body = client(running=True).get("/metrics").text
    for secret_type in SECRET_TYPES:
        assert f'scrubber_redactions_total{{secret_type="{secret_type}"}}' in body, secret_type


def test_metrics_carries_the_default_collectors_like_every_other_target() -> None:
    body = client(running=True).get("/metrics").text
    assert "python_gc_objects_collected_total" in body
    # prometheus_client's process collector reads /proc, so process_* appears
    # on Linux (where this service is deployed) and not on the maintainer's
    # macOS — asserting it here would fail on the machine that runs the suite.
    if sys.platform.startswith("linux"):
        assert "process_cpu_seconds_total" in body
