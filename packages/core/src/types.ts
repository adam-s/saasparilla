// Domain types shared by the assembler, classifier, and (via import) the API.
// Times are epoch milliseconds inside core (pure numbers — no Date coupling);
// the API layer converts to/from timestamptz at its boundary.

export type Shape =
  | "delegation"
  | "one-shot"
  | "thrash"
  | "correction-loop"
  | "explore-heavy"
  | "hand-holding"
  | "other";

export type ToolCategory = "read" | "write" | "execute" | "delegate" | "other";

export interface AssembledToolCall {
  id: string;
  name: string;
  /** tool_input.file_path when present — used ONLY for thrash detection. */
  filePath: string | null;
  startedAt: number;
  durationMs: number | null; // null: session interrupted before the result
  isError: boolean;
}

export interface AssembledTurn {
  idx: number;
  promptUuid: string | null;
  promptChars: number;
  startedAt: number;
  endedAt: number | null;
  inputTokens: number;
  outputTokens: number;
  toolCalls: AssembledToolCall[];
}

export interface AssembledSession {
  sessionId: string | null;
  title: string | null;
  model: string | null; // last assistant model seen
  gitBranch: string | null;
  ccVersion: string | null;
  startedAt: number;
  endedAt: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  turns: AssembledTurn[];
  sidechainToolCalls: number;
  attachmentCount: number;
  malformedLines: number;
  /** record types outside the known set, counted for the drift metric */
  unrecognizedByType: Record<string, number>;
}

export interface ShapeResult {
  shape: Shape;
  /** the feature values that fired, verbatim for the Session page */
  evidence: string[];
}

const TOOL_CATEGORIES: ReadonlyArray<[ToolCategory, ReadonlySet<string>]> = [
  ["read", new Set(["Read", "Grep", "Glob", "WebFetch", "WebSearch", "ToolSearch"])],
  ["write", new Set(["Edit", "Write", "NotebookEdit"])],
  ["execute", new Set(["Bash"])],
  ["delegate", new Set(["Agent", "Task", "Workflow", "Skill"])],
];

export function toolCategory(name: string): ToolCategory {
  for (const [category, names] of TOOL_CATEGORIES) {
    if (names.has(name)) return category;
  }
  return "other";
}
