// Raw JSONL record types, per the verified schema in IMPLEMENTATION.md §2.1.
// The format is officially internal to Claude Code and can drift: every field
// is optional, unknown record types parse to their bare { type } and are
// counted upstream, never thrown on.

export interface UsagePayload {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  service_tier?: string;
}

export interface ContentBlock {
  type: string; // text | thinking | tool_use | tool_result | …
  text?: string;
  id?: string; // tool_use
  name?: string; // tool_use
  input?: Record<string, unknown>; // tool_use
  tool_use_id?: string; // tool_result
  is_error?: boolean; // tool_result
}

export interface RawRecord {
  type: string;
  uuid?: string;
  parentUuid?: string | null;
  timestamp?: string;
  sessionId?: string;
  isSidechain?: boolean;
  [key: string]: unknown;
}

export interface UserRecord extends RawRecord {
  type: "user";
  promptId?: string;
  cwd?: string;
  gitBranch?: string;
  version?: string;
  isMeta?: boolean;
  message?: { role?: string; content?: ContentBlock[] | string };
  toolUseResult?: { durationMs?: number; interrupted?: boolean; [key: string]: unknown };
}

export interface AssistantRecord extends RawRecord {
  type: "assistant";
  requestId?: string;
  message?: { id?: string; model?: string; usage?: UsagePayload; content?: ContentBlock[] };
}

export interface AiTitleRecord extends RawRecord {
  type: "ai-title";
  aiTitle?: string;
}

/** A user-set session title; outranks the model-generated ai-title. */
export interface CustomTitleRecord extends RawRecord {
  type: "custom-title";
  customTitle?: string;
}

export const isUserRecord = (r: RawRecord): r is UserRecord => r.type === "user";
export const isAssistantRecord = (r: RawRecord): r is AssistantRecord => r.type === "assistant";
export const isAiTitleRecord = (r: RawRecord): r is AiTitleRecord => r.type === "ai-title";
export const isCustomTitleRecord = (r: RawRecord): r is CustomTitleRecord =>
  r.type === "custom-title";

/**
 * Types we understand; anything else counts into unrecognizedByType, and a
 * rising count is the Claude-Code-schema-drift alarm. The second group was
 * observed on this machine 2026-08-12 and is absent from IMPLEMENTATION.md
 * §2.1's original table — listed here (rather than left "unrecognized") so
 * the alarm stays a signal instead of a permanently-high constant.
 */
export const KNOWN_RECORD_TYPES: ReadonlySet<string> = new Set([
  "user",
  "assistant",
  "attachment",
  "queue-operation",
  "file-history-snapshot",
  "file-history-delta",
  "ai-title",
  "last-prompt",
  // observed 2026-08-12, all ignored except custom-title
  "custom-title", // { customTitle }
  "mode", // { mode: "normal" }
  "system", // { subtype, direction, content } — e.g. refusal fallbacks
  "bridge-session",
  "frame-link",
  "pr-link", // { prNumber, prUrl, prRepository }
  "relocated", // { relocatedCwd }
  "worktree-state",
  "permission-mode",
]);
