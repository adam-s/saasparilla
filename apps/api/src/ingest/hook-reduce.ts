// Hook payload reduction — the privacy boundary for the hook path
// (02-data-plane.md §Privacy rules, §/hooks behavior).
//
// Bodies are dropped BEFORE the row is written: tool_input, tool_output,
// user_prompt and last_assistant_message never reach Postgres. Only ids,
// names, cwd, timings and flags survive. This module is deliberately pure and
// transport-free: M6 ports it to Python for the Kafka scrubber, and a shared
// JSON fixture asserts the two implementations agree.

import { stripNullBytes } from "../common/json-safe.ts";

export interface HookPayload {
  hook_event_name?: string;
  session_id?: string;
  prompt_id?: string;
  transcript_path?: string;
  cwd?: string;
  permission_mode?: string;
  tool_name?: string;
  tool_use_id?: string;
  stop_reason?: string;
  resume_reason?: string;
  model?: string;
  timestamp?: string;
  [key: string]: unknown;
}

/** Body fields that must never be persisted, in any hook event. */
export const BODY_FIELDS = [
  "tool_input",
  "tool_output",
  "tool_response",
  "user_prompt",
  "prompt",
  "last_assistant_message",
  "message",
  "content",
] as const;

/**
 * Drops body fields wherever they appear, at any depth. This runs over EVERY
 * event, hook or not: generic /events payloads are arbitrary by contract, so
 * the rule has to be a deny-list — keep-listing them would delete the
 * caller's own data. The scrubber applies the identical function in Python.
 */
export function stripBodies<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripBodies) as T;
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if ((BODY_FIELDS as readonly string[]).includes(key)) continue;
      out[key] = stripBodies(item);
    }
    return out as T;
  }
  return value;
}

/** Structural fields that survive reduction. */
const KEEP_FIELDS = [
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
] as const;

const camel = (eventName: string): string =>
  eventName.charAt(0).toLowerCase() + eventName.slice(1);


/**
 * Allow-listing keys is not enough: a keep-listed key can carry an object,
 * and that object's contents would be stored verbatim. Keep-listed values are
 * coerced to scalars so no nested body can ride in on a structural field.
 */
function scalar(value: unknown): string | number | boolean | null {
  if (typeof value === "string") return stripNullBytes(value).slice(0, 512);
  if (typeof value === "number" || typeof value === "boolean") return value;
  return null; // objects and arrays are dropped, never serialized in
}

/**
 * Derives the idempotency key. Every hook type gets a key that is stable
 * under redelivery but distinct per real occurrence — delivery is
 * at-least-once and unordered, so nothing may depend on arrival order.
 */
export function deriveInsertId(p: HookPayload): string | null {
  const session = p.session_id ?? "";
  switch (p.hook_event_name) {
    case "PostToolUse":
      // Typed string, but a hook body is caller-supplied JSON: a numeric
      // tool_use_id would otherwise become a non-string idempotency key.
      return typeof p.tool_use_id === "string" && p.tool_use_id !== "" ? p.tool_use_id : null;
    case "Stop":
      return `${session}:${p.prompt_id ?? ""}:stop`;
    case "UserPromptSubmit":
      return `${p.prompt_id ?? ""}:prompt`;
    case "SessionStart": {
      // no per-start id exists, so bucket by minute: a redelivered start
      // dedupes, a genuine restart a minute later does not
      const ts = p.timestamp !== undefined ? Date.parse(p.timestamp) : Number.NaN;
      const minute = Number.isNaN(ts)
        ? "unknown"
        : new Date(Math.floor(ts / 60_000) * 60_000).toISOString();
      return `${session}:start:${minute}`;
    }
    default:
      return null;
  }
}

export interface ReducedEvent {
  insertId: string;
  type: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}

/** @returns null when the payload is JSON but not a hook shape we recognize. */
export function reduceHookPayload(raw: HookPayload): ReducedEvent | null {
  const eventName = raw.hook_event_name;
  if (typeof eventName !== "string" || eventName === "") return null;
  const insertId = deriveInsertId(raw);
  if (insertId === null) return null;

  const payload: Record<string, unknown> = {};
  for (const field of KEEP_FIELDS) {
    const value = scalar(raw[field]);
    if (value !== null) payload[field] = value;
  }
  // transcript_path is a filesystem path to prompt content; keep only its
  // basename so the row cannot be used to locate or re-read the transcript.
  if (typeof raw.transcript_path === "string") {
    const parts = stripNullBytes(raw.transcript_path).split("/");
    payload["transcript_file"] = parts[parts.length - 1];
  }

  const occurredAt =
    typeof raw.timestamp === "string" && !Number.isNaN(Date.parse(raw.timestamp))
      ? new Date(raw.timestamp).toISOString()
      : new Date().toISOString();

  return { insertId, type: `hook.${camel(eventName)}`, occurredAt, payload };
}
