"""Payload reduction — a port of apps/api/src/ingest/hook-reduce.ts.

Two functions, two jobs:

* ``strip_bodies`` runs over EVERY event the scrubber consumes. It removes the
  forbidden fields wherever they appear. Generic /events payloads are
  arbitrary by contract, so this is a deny-list, not a keep-list — keep-listing
  them would delete the caller's data.
* ``reduce_hook_payload`` is the full hook reduction (keep-list + scalar
  coercion + derived idempotency key). The API applies it at intake, so no
  message on the topic needs it today — it exists as the port the shared
  fixture holds the TS original to, and as the function a direct-to-topic
  hook producer would call. It is NOT on the consume path (``pipeline.py``
  calls ``strip_bodies``), so read it as a contract, not as live enforcement.

fixtures/pipeline/reduction-cases.json is replayed by both implementations —
that fixture, not this docstring, is what keeps them equal.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any

# Never persisted, in any event, at any depth.
BODY_FIELDS = (
    "tool_input",
    "tool_output",
    "tool_response",
    "user_prompt",
    "prompt",
    "last_assistant_message",
    "message",
    "content",
)

# Structural fields that survive a hook reduction.
KEEP_FIELDS = (
    "hook_event_name",
    "session_id",
    "prompt_id",
    "cwd",
    "permission_mode",
    "tool_name",
    "tool_use_id",
    "stop_reason",
    "resume_reason",
    "model",
    "duration_ms",
    "success",
)

MAX_STRING = 512


def strip_null_bytes(value: Any) -> Any:
    """Postgres text and jsonb cannot store U+0000; strip at the boundary."""
    if isinstance(value, str):
        return value.replace("\x00", "")
    if isinstance(value, list):
        return [strip_null_bytes(item) for item in value]
    if isinstance(value, dict):
        return {k.replace("\x00", ""): strip_null_bytes(v) for k, v in value.items()}
    return value


def strip_bodies(value: Any) -> Any:
    """Drop body fields wherever they appear, at any depth."""
    if isinstance(value, list):
        return [strip_bodies(item) for item in value]
    if isinstance(value, dict):
        return {k: strip_bodies(v) for k, v in value.items() if k not in BODY_FIELDS}
    return value


def _scalar(value: Any) -> str | int | float | bool | None:
    """Keep-listing a KEY is not enough: the key can carry an object, and that
    object's contents would be stored verbatim. Kept values are coerced to
    scalars so no nested body rides in on a structural field.

    Both sides cap at 512 CODE POINTS (TS spreads before slicing): slicing
    UTF-16 units there cut a string of astral emoji at half this one's length.
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return strip_null_bytes(value)[:MAX_STRING]
    if isinstance(value, (int, float)):
        return value
    return None


def _id_part(value: Any) -> str:
    """An id component: strings pass through, anything else is not an id."""
    return value if isinstance(value, str) else ""


def derive_insert_id(payload: dict[str, Any]) -> str | None:
    """Stable under redelivery, distinct per real occurrence. Delivery is
    at-least-once and unordered, so nothing may depend on arrival order."""
    # Strings only, on both sides: `or ""` treated 0 and False as absent while
    # TS interpolated them, and the two languages spell falsy scalars
    # differently ("false" vs "False") — drift the fixture never sampled.
    session = _id_part(payload.get("session_id"))
    event = payload.get("hook_event_name")
    if event == "PostToolUse":
        tool_use_id = payload.get("tool_use_id")
        return tool_use_id if isinstance(tool_use_id, str) and tool_use_id != "" else None
    if event == "Stop":
        return f"{session}:{_id_part(payload.get('prompt_id'))}:stop"
    if event == "UserPromptSubmit":
        return f"{_id_part(payload.get('prompt_id'))}:prompt"
    if event == "SessionStart":
        # No per-start id exists, so bucket by minute: a redelivered start
        # dedupes, a genuine restart a minute later does not.
        minute = _minute_bucket(payload.get("timestamp"))
        return f"{session}:start:{minute}"
    return None


# ISO-8601 date-time and ONLY that — the same grammar hook-reduce.ts enforces.
# fromisoformat alone is broader than it looks (it takes "20260812" and a bare
# date), and Date.parse is broader still; pinning one grammar in both files is
# what makes "the two implementations agree" mean anything off the fixture.
ISO_8601 = re.compile(
    r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?$"
)


def _parse_iso(value: Any) -> datetime | None:
    if not isinstance(value, str) or not ISO_8601.match(value):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    # No zone designator ⇒ UTC, matching the TS side. JS would otherwise read
    # the same string as LOCAL time and land it hours away.
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def _iso_z(value: datetime) -> str:
    """The exact spelling JS toISOString() produces: milliseconds, then Z."""
    return value.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + (
        f"{value.microsecond // 1000:03d}Z"
    )


def _minute_bucket(timestamp: Any) -> str:
    parsed = _parse_iso(timestamp)
    if parsed is None:
        return "unknown"
    floored = parsed.astimezone(UTC).replace(second=0, microsecond=0)
    return _iso_z(floored)


def camel(event_name: str) -> str:
    return event_name[:1].lower() + event_name[1:]


def reduce_hook_payload(raw: dict[str, Any], now: datetime | None = None) -> dict[str, Any] | None:
    """Returns the reduced event, or None when the body is JSON but not a hook
    shape we recognize."""
    event_name = raw.get("hook_event_name")
    if not isinstance(event_name, str) or event_name == "":
        return None
    insert_id = derive_insert_id(raw)
    if insert_id is None:
        return None

    payload: dict[str, Any] = {}
    for field in KEEP_FIELDS:
        value = _scalar(raw.get(field))
        if value is not None:
            payload[field] = value

    # transcript_path locates prompt content on disk; keep only the basename so
    # the row cannot be used to find or re-read the transcript.
    transcript_path = raw.get("transcript_path")
    if isinstance(transcript_path, str):
        payload["transcript_file"] = strip_null_bytes(transcript_path).split("/")[-1]

    occurred = _parse_iso(raw.get("timestamp"))
    occurred_at = _iso_z(occurred if occurred is not None else (now or datetime.now(UTC)))

    return {
        "insertId": insert_id,
        "type": f"hook.{camel(event_name)}",
        "occurredAt": occurred_at,
        "payload": payload,
    }
