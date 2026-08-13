"""The Python half of the cross-language contract.

apps/api/test/parity.test.ts replays the same files through the TS
implementations. tools/pipeline-fixtures.ts writes them only when both sides
already agree, so a failure here means one side moved.
"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

import pytest

from scrubber.redact import redact_string
from scrubber.reduce import reduce_hook_payload, strip_bodies

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "pipeline"
# Must equal tools/pipeline-fixtures.ts's NOW — the "no usable timestamp"
# cases were generated with it.
NOW = datetime.fromisoformat("2026-08-12T18:30:00.000+00:00")

REDACTION = json.loads((FIXTURES / "redaction-cases.json").read_text())["cases"]
REDUCTION = json.loads((FIXTURES / "reduction-cases.json").read_text())


def test_fixtures_are_not_empty() -> None:
    # An empty file would pass every parametrized case below.
    assert len(REDACTION) >= 13
    assert len(REDUCTION["reduction"]) + len(REDUCTION["stripping"]) >= 19


@pytest.mark.parametrize("case", REDACTION, ids=lambda c: c["name"])
def test_redaction(case: dict) -> None:
    value, counts = redact_string(case["input"])
    assert value == case["expected"]
    assert counts == case["counts"]


@pytest.mark.parametrize("case", REDUCTION["reduction"], ids=lambda c: c["name"])
def test_reduction(case: dict) -> None:
    assert reduce_hook_payload(case["input"], NOW) == case["expected"]


@pytest.mark.parametrize("case", REDUCTION["stripping"], ids=lambda c: c["name"])
def test_stripping(case: dict) -> None:
    assert strip_bodies(case["input"]) == case["expected"]
