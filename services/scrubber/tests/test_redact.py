"""Redaction behaviour that is Python-side only, plus the anti-drift check.

The point of the drift test: our patterns are TAKEN from detect-secrets at
import time, so a library bump changes what we redact. That is deliberate —
but it must be a visible, reviewed change, not a silent one, because the TS
mirror in apps/api cannot follow a bump on its own.
"""

from __future__ import annotations

from detect_secrets.plugins.aws import AWSKeyDetector
from detect_secrets.plugins.basic_auth import BasicAuthDetector
from detect_secrets.plugins.github_token import GitHubTokenDetector
from detect_secrets.plugins.private_key import PrivateKeyDetector
from detect_secrets.plugins.slack import SlackDetector
from detect_secrets.plugins.stripe import StripeDetector

from scrubber.redact import PATTERNS, redact_json, redact_string

EXPECTED_SOURCES = [
    ("aws-key", r"(?:A3T[A-Z0-9]|ABIA|ACCA|AKIA|ASIA)[0-9A-Z]{16}"),
    # The quotes are backslash-escaped INSIDE the character class upstream;
    # copied exactly, because this test's whole job is byte equality.
    (
        "aws-key",
        r"""aws.{0,20}?(?:key|pwd|pw|password|pass|token).{0,20}?[\'\"]([0-9a-zA-Z/+]{40})[\'\"]""",
    ),
    ("github-token", r"(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36}"),
    ("slack-token", r"xox(?:a|b|p|o|s|r)-(?:\d+-)+[a-z0-9]+"),
    (
        "slack-token",
        r"https://hooks\.slack\.com/services/T[a-zA-Z0-9_]+/B[a-zA-Z0-9_]+/[a-zA-Z0-9_]+",
    ),
    ("stripe-key", r"(?:r|s)k_live_[0-9a-zA-Z]{24}"),
]


def test_patterns_still_match_the_upstream_plugins() -> None:
    """A detect-secrets bump that changes a regex must fail here, loudly."""
    actual = [(p.secret_type, p.regex.pattern) for p in PATTERNS]
    assert actual[: len(EXPECTED_SOURCES)] == EXPECTED_SOURCES
    assert actual[6] == (
        "private-key",
        "|".join(r.pattern for r in PrivateKeyDetector.denylist),
    )
    assert actual[7] == ("basic-auth", BasicAuthDetector.denylist[0].pattern)


def test_every_mirrored_plugin_is_represented() -> None:
    """Enumerated from the plugins we claim to mirror, not from a hand list."""
    mirrored = {
        AWSKeyDetector: "aws-key",
        GitHubTokenDetector: "github-token",
        SlackDetector: "slack-token",
        StripeDetector: "stripe-key",
        PrivateKeyDetector: "private-key",
        BasicAuthDetector: "basic-auth",
    }
    covered = {p.secret_type for p in PATTERNS}
    assert covered == set(mirrored.values())


def test_redaction_is_idempotent() -> None:
    once, _ = redact_string("key AKIAIOSFODNN7EXAMPLE here")
    twice, counts = redact_string(once)
    assert twice == once
    assert counts == {}


def test_redact_json_walks_values_not_keys() -> None:
    value, counts = redact_json(
        {
            "AKIAIOSFODNN7EXAMPLE": "key-as-a-field-name",
            "title": "leaked AKIAIOSFODNN7EXAMPLE",
            "nested": [{"branch": "ghp_012345678901234567890123456789012345"}],
            "count": 7,
        }
    )
    assert list(value.keys()) == ["AKIAIOSFODNN7EXAMPLE", "title", "nested", "count"]
    assert value["title"] == "leaked [REDACTED:aws-key]"
    assert value["nested"][0]["branch"] == "[REDACTED:github-token]"
    assert value["count"] == 7
    assert counts == {"aws-key": 1, "github-token": 1}
