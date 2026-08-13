"""The scrubber's slice of the metric catalog (docs/observability.md §2).

One custom metric, deliberately: `scrubber_redactions_total` is the proof the
privacy pipeline ran. Liveness is `up{job="scrubber"}` and the API-side
`kafka_consumer_lag` — a service that stops consuming shows there whether or
not it can still serve its own /metrics.

The process/python collectors come along on the default registry, so this
target looks like every other one to Prometheus.
"""

from __future__ import annotations

from prometheus_client import REGISTRY, Counter, Histogram, generate_latest

redactions_total = Counter(
    "scrubber_redactions",  # prometheus_client appends the _total suffix
    "Secrets replaced with a placeholder, by detector type",
    ["secret_type"],
)

# Measured from the outbox row's creation — i.e. from the moment the API
# accepted the event — not from the produce, so the number covers the whole
# journey the budget names, relay latency included. Only the consumer can
# observe it: it is the only process present at the end.
event_to_pg_seconds = Histogram(
    "pipeline_event_to_pg_seconds",
    "Seconds from event intake to the row landing in Postgres",
    buckets=(0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10),
)


def observe_journey(seconds: float) -> None:
    # A clock skew between producer and consumer can make this negative;
    # dropping it beats recording a journey that finished before it started.
    if seconds >= 0:
        event_to_pg_seconds.observe(seconds)


def initialize(secret_types: list[str]) -> None:
    """Emit a 0 series per detector at startup.

    A labelled counter has no series until its first increment, and "no
    series" reads as "no detector" — the same ambiguity the catalog refuses
    for pending metrics. Zero here means: this detector ran and found nothing.
    """
    for secret_type in sorted(set(secret_types)):
        redactions_total.labels(secret_type=secret_type)


def record_redactions(counts: dict[str, int]) -> None:
    for secret_type, n in counts.items():
        redactions_total.labels(secret_type=secret_type).inc(n)


def render() -> bytes:
    return generate_latest(REGISTRY)
