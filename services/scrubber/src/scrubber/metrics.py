"""The scrubber's slice of the metric catalog (docs/observability.md §2).

One custom metric, deliberately: `scrubber_redactions_total` is the proof the
privacy pipeline ran. Liveness is `up{job="scrubber"}` and the API-side
`kafka_consumer_lag` — a service that stops consuming shows there whether or
not it can still serve its own /metrics.

The process/python collectors come along on the default registry, so this
target looks like every other one to Prometheus.
"""

from __future__ import annotations

from prometheus_client import REGISTRY, Counter, generate_latest

redactions_total = Counter(
    "scrubber_redactions",  # prometheus_client appends the _total suffix
    "Secrets replaced with a placeholder, by detector type",
    ["secret_type"],
)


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
