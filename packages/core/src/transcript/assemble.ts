// records → AssembledSession (IMPLEMENTATION.md §4.2). The load-bearing
// disambiguation: a `user` record is a TOOL RESULT, not a new prompt, when
// its content has a tool_result block or the record carries toolUseResult;
// only non-meta, non-sidechain user records with text start a turn.
// Assistant usage is folded as a DELTA per requestId: Claude Code may write
// several records for one request (one per content block, usage repeated or
// cumulative) — summing raw records would double-count tokens.
import type {
  AssembledSession,
  AssembledToolCall,
  AssembledTurn,
} from "../types.ts";
import type { ContentBlock, RawRecord, UsagePayload, UserRecord } from "./records.ts";
import {
  KNOWN_RECORD_TYPES,
  isAiTitleRecord,
  isAssistantRecord,
  isUserRecord,
} from "./records.ts";
import { countNonEmptyLines, parseFile } from "./parse.ts";

interface PendingCall {
  id: string;
  name: string;
  filePath: string | null;
  startedAt: number;
  turnIdx: number;
}

const contentBlocks = (content: ContentBlock[] | string | undefined): ContentBlock[] =>
  Array.isArray(content) ? content : [];

const textChars = (content: ContentBlock[] | string | undefined): number => {
  if (typeof content === "string") return content.length;
  let n = 0;
  for (const block of contentBlocks(content)) if (block.type === "text") n += block.text?.length ?? 0;
  return n;
};

const isToolResultRecord = (r: UserRecord): boolean =>
  r.toolUseResult !== undefined ||
  contentBlocks(r.message?.content).some((b) => b.type === "tool_result");

const usageTotals = (u: UsagePayload | undefined) => ({
  input: u?.input_tokens ?? 0,
  output: u?.output_tokens ?? 0,
  cacheRead: u?.cache_read_input_tokens ?? 0,
  cacheCreation: u?.cache_creation_input_tokens ?? 0,
});

export function assembleSession(records: RawRecord[], malformedLines = 0): AssembledSession {
  if (records.length === 0)
    throw new Error("empty transcript: refusing to assemble a session from zero records");

  const s: AssembledSession = {
    sessionId: null,
    title: null,
    model: null,
    gitBranch: null,
    ccVersion: null,
    startedAt: Number.POSITIVE_INFINITY,
    endedAt: Number.NEGATIVE_INFINITY,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    turns: [],
    sidechainToolCalls: 0,
    attachmentCount: 0,
    malformedLines,
    unrecognizedByType: {},
  };

  const pending = new Map<string, PendingCall>();
  // requestId → what we already folded in, so repeated records add only deltas
  const folded = new Map<string, ReturnType<typeof usageTotals>>();
  let lastMainTs: number | null = null;
  let lastTs: number | null = null;

  const currentTurn = (): AssembledTurn | null => s.turns[s.turns.length - 1] ?? null;

  for (const record of records) {
    const ts = record.timestamp !== undefined ? Date.parse(record.timestamp) : NaN;
    const recordTs: number | null = Number.isNaN(ts) ? lastTs : ts;
    if (recordTs !== null) {
      lastTs = recordTs;
      if (recordTs < s.startedAt) s.startedAt = recordTs;
      if (recordTs > s.endedAt) s.endedAt = recordTs;
    }
    if (record.sessionId !== undefined && s.sessionId === null) s.sessionId = record.sessionId;

    if (!KNOWN_RECORD_TYPES.has(record.type)) {
      s.unrecognizedByType[record.type] = (s.unrecognizedByType[record.type] ?? 0) + 1;
      continue;
    }
    if (record.type === "attachment") {
      s.attachmentCount++;
      continue;
    }
    if (isAiTitleRecord(record)) {
      if (record.aiTitle !== undefined) s.title = record.aiTitle;
      continue;
    }

    if (isAssistantRecord(record)) {
      const key = record.requestId ?? record.uuid ?? `anon:${recordTs}`;
      const now = usageTotals(record.message?.usage);
      const before = folded.get(key) ?? { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
      const delta = {
        input: Math.max(0, now.input - before.input),
        output: Math.max(0, now.output - before.output),
        cacheRead: Math.max(0, now.cacheRead - before.cacheRead),
        cacheCreation: Math.max(0, now.cacheCreation - before.cacheCreation),
      };
      folded.set(key, {
        input: Math.max(now.input, before.input),
        output: Math.max(now.output, before.output),
        cacheRead: Math.max(now.cacheRead, before.cacheRead),
        cacheCreation: Math.max(now.cacheCreation, before.cacheCreation),
      });
      s.inputTokens += delta.input;
      s.outputTokens += delta.output;
      s.cacheReadTokens += delta.cacheRead;
      s.cacheCreationTokens += delta.cacheCreation;

      if (record.isSidechain === true) {
        for (const block of contentBlocks(record.message?.content))
          if (block.type === "tool_use") s.sidechainToolCalls++;
        continue;
      }

      if (record.message?.model !== undefined) s.model = record.message.model;
      const turn = currentTurn();
      if (turn !== null) {
        turn.inputTokens += delta.input;
        turn.outputTokens += delta.output;
        for (const block of contentBlocks(record.message?.content)) {
          if (block.type === "tool_use" && block.id !== undefined) {
            const input = block.input ?? {};
            const filePath = typeof input["file_path"] === "string" ? input["file_path"] : null;
            pending.set(block.id, {
              id: block.id,
              name: block.name ?? "(unknown)",
              filePath,
              startedAt: recordTs ?? turn.startedAt,
              turnIdx: turn.idx,
            });
          }
        }
      }
      if (recordTs !== null) lastMainTs = recordTs;
      continue;
    }

    if (isUserRecord(record)) {
      if (record.gitBranch !== undefined && s.gitBranch === null) s.gitBranch = record.gitBranch;
      if (record.version !== undefined && s.ccVersion === null) s.ccVersion = record.version;
      if (record.isSidechain === true) continue; // sidechain results/prompts: totals only

      if (isToolResultRecord(record)) {
        for (const block of contentBlocks(record.message?.content)) {
          if (block.type !== "tool_result" || block.tool_use_id === undefined) continue;
          const open = pending.get(block.tool_use_id);
          if (open === undefined) continue;
          pending.delete(block.tool_use_id);
          const durationMs =
            record.toolUseResult?.durationMs ??
            (recordTs !== null ? Math.max(0, recordTs - open.startedAt) : null);
          const call: AssembledToolCall = {
            id: open.id,
            name: open.name,
            filePath: open.filePath,
            startedAt: open.startedAt,
            durationMs,
            isError: block.is_error ?? false,
          };
          s.turns.find((t) => t.idx === open.turnIdx)?.toolCalls.push(call);
        }
        if (recordTs !== null) lastMainTs = recordTs;
        continue;
      }

      const chars = textChars(record.message?.content);
      if (record.isMeta === true || chars === 0) {
        if (recordTs !== null) lastMainTs = recordTs;
        continue;
      }
      // a genuine new prompt: close the previous turn at the last main-chain record
      const prev = currentTurn();
      if (prev !== null && prev.endedAt === null) prev.endedAt = lastMainTs ?? prev.startedAt;
      s.turns.push({
        idx: s.turns.length,
        promptUuid: record.uuid ?? null,
        promptChars: chars,
        startedAt: recordTs ?? lastMainTs ?? s.startedAt,
        endedAt: null,
        inputTokens: 0,
        outputTokens: 0,
        toolCalls: [],
      });
      if (recordTs !== null) lastMainTs = recordTs;
    }
  }

  // interrupted session: unmatched tool_use closes with null duration
  for (const open of pending.values()) {
    const call: AssembledToolCall = {
      id: open.id,
      name: open.name,
      filePath: open.filePath,
      startedAt: open.startedAt,
      durationMs: null,
      isError: false,
    };
    s.turns.find((t) => t.idx === open.turnIdx)?.toolCalls.push(call);
  }
  const last = currentTurn();
  if (last !== null && last.endedAt === null) last.endedAt = lastMainTs ?? last.startedAt;
  for (const turn of s.turns) turn.toolCalls.sort((a, b) => a.startedAt - b.startedAt);

  if (!Number.isFinite(s.startedAt) || !Number.isFinite(s.endedAt))
    throw new Error("transcript has no parseable timestamps");
  return s;
}

/** Convenience: raw file text → AssembledSession, counting malformed lines. */
export function assembleFromText(text: string): AssembledSession {
  const records = parseFile(text);
  const malformed = countNonEmptyLines(text) - records.length;
  return assembleSession(records, malformed);
}
