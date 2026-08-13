"""Secret redaction — the pipeline's privacy enforcement.

The patterns are detect-secrets' own regex plugins, taken from the installed
library at import time rather than copied: a library bump changes our
behaviour deliberately, and tests/test_patterns.py pins what we take.

Entropy-based plugins are excluded on purpose. They score context, so the TS
mirror in apps/api (TRANSPORT=direct) could not be held to the same answer,
and "the two transports redact differently" is worse than "we catch the
high-confidence patterns".

Complexity: O(total string length x pattern count) — one linear scan per
pattern over each kept string.
"""

from __future__ import annotations

import re
from typing import Any, NamedTuple

from detect_secrets.plugins.aws import AWSKeyDetector
from detect_secrets.plugins.basic_auth import BasicAuthDetector
from detect_secrets.plugins.github_token import GitHubTokenDetector
from detect_secrets.plugins.private_key import PrivateKeyDetector
from detect_secrets.plugins.slack import SlackDetector
from detect_secrets.plugins.stripe import StripeDetector


class Pattern(NamedTuple):
    secret_type: str
    regex: re.Pattern[str]
    # Replace this group instead of the whole match: the secret in a
    # user:pass@host URL is the password, and blanking the whole match would
    # destroy the host an operator still needs to read.
    group: int | None


def _combined(detector: type, flags: int = 0) -> re.Pattern[str]:
    """Alternation over one plugin's denylist, in the plugin's own order.

    Matches the single combined pattern the TS mirror uses, so both count one
    replacement per occurrence rather than one per sub-pattern.
    """
    return re.compile("|".join(r.pattern for r in detector.denylist), flags)


# Order is part of the contract: the TS mirror applies the same list in the
# same sequence, and each pass scans the previous pass's output.
PATTERNS: list[Pattern] = [
    Pattern("aws-key", AWSKeyDetector.denylist[0], None),
    Pattern("aws-key", AWSKeyDetector.denylist[1], 1),
    # Whole match, not group 1: that group is the `ghp` prefix, and redacting
    # only the prefix would leave 36 characters of live token in the row.
    Pattern("github-token", GitHubTokenDetector.denylist[0], None),
    Pattern("slack-token", SlackDetector.denylist[0], None),
    Pattern("slack-token", SlackDetector.denylist[1], None),
    Pattern("stripe-key", StripeDetector.denylist[0], None),
    Pattern("private-key", _combined(PrivateKeyDetector), None),
    Pattern("basic-auth", BasicAuthDetector.denylist[0], 1),
]


def placeholder(secret_type: str) -> str:
    return f"[REDACTED:{secret_type}]"


def redact_string(value: str) -> tuple[str, dict[str, int]]:
    """Redact one string. Returns the new value and per-type counts."""
    counts: dict[str, int] = {}
    for pattern in PATTERNS:
        out: list[str] = []
        cursor = 0
        for match in pattern.regex.finditer(value):
            start, end = match.span(pattern.group if pattern.group is not None else 0)
            if start < 0:  # optional group did not participate
                continue
            out.append(value[cursor:start])
            out.append(placeholder(pattern.secret_type))
            cursor = end
            counts[pattern.secret_type] = counts.get(pattern.secret_type, 0) + 1
        out.append(value[cursor:])
        value = "".join(out)
    return value, counts


def redact_json(value: Any) -> tuple[Any, dict[str, int]]:
    """Walk a JSON value, redacting every string inside it.

    Object KEYS are left alone: a key carrying a secret would be a schema bug,
    and rewriting keys would change the shape the reader expects.
    """
    counts: dict[str, int] = {}

    def walk(node: Any) -> Any:
        if isinstance(node, str):
            redacted, found = redact_string(node)
            for secret_type, n in found.items():
                counts[secret_type] = counts.get(secret_type, 0) + n
            return redacted
        if isinstance(node, list):
            return [walk(item) for item in node]
        if isinstance(node, dict):
            return {key: walk(item) for key, item in node.items()}
        return node

    return walk(value), counts
