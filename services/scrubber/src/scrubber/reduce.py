"""Payload reduction — a port of apps/api/src/ingest/hook-reduce.ts.

Two functions, two jobs:

* ``strip_bodies`` runs over EVERY event the scrubber consumes. It removes the
  forbidden fields wherever they appear. Generic /events payloads are
  arbitrary by contract, so this is a deny-list, not a keep-list — keep-listing
  them would delete the caller's data.
* ``reduce_hook_payload`` is the full hook reduction (keep-list + scalar
  coercion + derived idempotency key). The API applies it at intake so bodies
  never touch Postgres at all; the scrubber owns the same rules so the topic
  is enforced even for a producer that skipped them.

fixtures/pipeline/reduction-cases.json is replayed by both implementations —
that fixture, not this docstring, is what keeps them equal.
"""

from __future__ import annotations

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

    (The 512 cap counts characters here and UTF-16 code units in TS. Both cut
    at the same place for every ASCII string, which is what hook fields are;
    a shared fixture case would be the wrong place to explore the difference.)
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return strip_null_bytes(value)[:MAX_STRING]
    if isinstance(value, (int, float)):
        return value
    return None


def derive_insert_id(payload: dict[str, Any]) -> str | None:
    """Stable under redelivery, distinct per real occurrence. Delivery is
    at-least-once and unordered, so nothing may depend on arrival order."""
    session = payload.get("session_id") or ""
    event = payload.get("hook_event_name")
    if event == "PostToolUse":
        tool_use_id = payload.get("tool_use_id")
        return tool_use_id if isinstance(tool_use_id, str) and tool_use_id != "" else None
    if event == "Stop":
        return f"{session}:{payload.get('prompt_id') or ''}:stop"
    if event == "UserPromptSubmit":
        return f"{payload.get('prompt_id') or ''}:prompt"
    if event == "SessionStart":
        # No per-start id exists, so bucket by minute: a redelivered start
        # dedupes, a genuine restart a minute later does not.
        minute = _minute_bucket(payload.get("timestamp"))
        return f"{session}:start:{minute}"
    return None


def _parse_iso(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        # JS Date.parse accepts a trailing Z; fromisoformat wants +00:00 on
        # Python < 3.11 and accepts Z since 3.11 — we pin 3.12.
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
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
