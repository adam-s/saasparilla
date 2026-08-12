// Complexity: parse O(lines); assemble O(records) single pass with a Map of
// pending tool_use blocks (turn attachment is O(1) — idx is the array index).
// Fixtures are hand-written synthetic JSONL — never captured from real
// transcripts (privacy hard rule).
import { describe, expect, it } from "vitest";
import { assembleFromText, assembleSession } from "../transcript/assemble.ts";
import { parseFile, parseLine } from "../transcript/parse.ts";

const T0 = "2026-05-01T10:00:00.000Z";
const T1 = "2026-05-01T10:00:05.000Z";
const T2 = "2026-05-01T10:00:09.000Z";
const T3 = "2026-05-01T10:00:20.000Z";
const T4 = "2026-05-01T10:03:00.000Z";

const jsonl = (...records: object[]): string => records.map((r) => JSON.stringify(r)).join("\n");

const prompt = (ts: string, text: string, over: object = {}) => ({
  type: "user",
  uuid: `u-${ts}`,
  timestamp: ts,
  sessionId: "11111111-1111-4111-8111-111111111111",
  gitBranch: "main",
  version: "2.1.0",
  message: { role: "user", content: [{ type: "text", text }] },
  ...over,
});

const assistant = (ts: string, over: object = {}) => ({
  type: "assistant",
  uuid: `a-${ts}`,
  requestId: `req-${ts}`,
  timestamp: ts,
  message: {
    model: "claude-opus-5",
    usage: { input_tokens: 100, output_tokens: 40, cache_read_input_tokens: 900 },
    content: [{ type: "text", text: "ok" }],
  },
  ...over,
});

const toolUse = (ts: string, id: string, name: string, input: object = {}) =>
  assistant(ts, {
    requestId: `req-tool-${id}`,
    message: {
      model: "claude-opus-5",
      usage: { input_tokens: 50, output_tokens: 20 },
      content: [{ type: "tool_use", id, name, input }],
    },
  });

const toolResult = (ts: string, id: string, over: object = {}, blockOver: object = {}) => ({
  type: "user",
  timestamp: ts,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, ...blockOver }] },
  toolUseResult: { durationMs: 1234 },
  ...over,
});

describe("parseLine / parseFile", () => {
  it("parses a valid line and rejects garbage", () => {
    expect(parseLine('{"type":"user"}')).toEqual({ type: "user" });
    expect(parseLine("not json")).toBeNull();
    expect(parseLine('{"no":"type"}')).toBeNull();
    expect(parseLine("")).toBeNull();
  });

  it("parseFile skips malformed lines", () => {
    const records = parseFile('{"type":"user"}\ngarbage\n{"type":"assistant"}');
    expect(records.map((r) => r.type)).toEqual(["user", "assistant"]);
  });
});

describe("assembleSession", () => {
  it("distinguishes prompts from tool results (the load-bearing rule)", () => {
    const s = assembleFromText(
      jsonl(
        prompt(T0, "please fix the bug"),
        toolUse(T1, "toolu_1", "Bash", { command: "ls" }),
        toolResult(T2, "toolu_1"),
        assistant(T3),
      ),
    );
    expect(s.turns).toHaveLength(1); // the tool-result user record starts NO turn
    expect(s.turns[0]!.promptChars).toBe("please fix the bug".length);
    expect(s.turns[0]!.toolCalls).toHaveLength(1);
    expect(s.turns[0]!.toolCalls[0]!.durationMs).toBe(1234); // from toolUseResult
    expect(s.turns[0]!.toolCalls[0]!.name).toBe("Bash");
  });

  it("closes unmatched tool_use with null duration (interrupted session)", () => {
    const s = assembleFromText(jsonl(prompt(T0, "go"), toolUse(T1, "toolu_9", "Edit")));
    expect(s.turns[0]!.toolCalls).toHaveLength(1);
    expect(s.turns[0]!.toolCalls[0]!.durationMs).toBeNull();
  });

  it("falls back to timestamp delta when toolUseResult.durationMs is absent", () => {
    const s = assembleFromText(
      jsonl(
        prompt(T0, "go"),
        toolUse(T1, "toolu_2", "Read"),
        toolResult(T2, "toolu_2", { toolUseResult: undefined }),
      ),
    );
    expect(s.turns[0]!.toolCalls[0]!.durationMs).toBe(Date.parse(T2) - Date.parse(T1));
  });

  it("marks errored tool results", () => {
    const s = assembleFromText(
      jsonl(
        prompt(T0, "go"),
        toolUse(T1, "toolu_3", "Bash"),
        toolResult(T2, "toolu_3", {}, { is_error: true }),
      ),
    );
    expect(s.turns[0]!.toolCalls[0]!.isError).toBe(true);
  });

  it("sidechain records: usage counts, tool calls count, but no turns", () => {
    const s = assembleFromText(
      jsonl(
        prompt(T0, "delegate"),
        assistant(T1),
        toolUse(T2, "toolu_sc", "Read", {}) as object & { isSidechain?: boolean },
        { ...toolUse(T3, "toolu_sc2", "Grep"), isSidechain: true },
        { ...prompt(T4, "sidechain internal prompt"), isSidechain: true },
      ),
    );
    expect(s.turns).toHaveLength(1);
    expect(s.sidechainToolCalls).toBe(1); // only the isSidechain tool_use
    // sidechain usage folded into session totals: 100+50+50 input across records
    expect(s.inputTokens).toBe(200);
  });

  it("meta and empty user records start no turn", () => {
    const s = assembleFromText(
      jsonl(prompt(T0, "real"), prompt(T1, "injected context", { isMeta: true }), assistant(T2)),
    );
    expect(s.turns).toHaveLength(1);
  });

  it("dedupes usage across repeated records of one request", () => {
    const twice = jsonl(
      prompt(T0, "go"),
      assistant(T1, { requestId: "req-same" }),
      assistant(T2, { requestId: "req-same" }), // identical usage → delta 0
    );
    const s = assembleFromText(twice);
    expect(s.inputTokens).toBe(100);
    expect(s.outputTokens).toBe(40);
    expect(s.cacheReadTokens).toBe(900);
  });

  it("adds only the increment for cumulative streamed usage", () => {
    const s = assembleFromText(
      jsonl(
        prompt(T0, "go"),
        assistant(T1, {
          requestId: "req-x",
          message: { model: "m", usage: { input_tokens: 100, output_tokens: 10 }, content: [] },
        }),
        assistant(T2, {
          requestId: "req-x",
          message: { model: "m", usage: { input_tokens: 100, output_tokens: 35 }, content: [] },
        }),
      ),
    );
    expect(s.outputTokens).toBe(35); // not 45
  });

  it("keeps tool calls emitted before the first prompt (resumed transcript)", () => {
    const s = assembleFromText(
      jsonl(
        toolUse(T0, "toolu_pre", "Read"), // assistant activity, no prompt yet
        toolResult(T1, "toolu_pre"),
        prompt(T2, "now a real prompt"),
        assistant(T3),
      ),
    );
    expect(s.turns).toHaveLength(1);
    expect(s.turns[0]!.toolCalls.map((c) => c.id)).toContain("toolu_pre");
  });

  it("closes a call from toolUseResult alone when exactly one is pending", () => {
    const s = assembleFromText(
      jsonl(
        prompt(T0, "go"),
        toolUse(T1, "toolu_solo", "Bash"),
        // a tool-result record carrying no tool_result block
        { type: "user", timestamp: T2, toolUseResult: { durationMs: 777 }, message: { role: "user", content: [] } },
      ),
    );
    expect(s.turns[0]!.toolCalls[0]!.durationMs).toBe(777);
  });

  it("leaves calls pending rather than mis-attributing when two are open", () => {
    const s = assembleFromText(
      jsonl(
        prompt(T0, "go"),
        toolUse(T1, "toolu_a", "Bash"),
        toolUse(T2, "toolu_b", "Read"),
        { type: "user", timestamp: T3, toolUseResult: { durationMs: 777 }, message: { role: "user", content: [] } },
      ),
    );
    // both close at EOF as interrupted, neither borrows the other's duration
    expect(s.turns[0]!.toolCalls.map((c) => c.durationMs)).toEqual([null, null]);
  });

  it("a user-set custom-title outranks the model's ai-title", () => {
    const s = assembleFromText(
      jsonl(
        { type: "ai-title", aiTitle: "model guess" },
        { type: "custom-title", customTitle: "my own name" },
        prompt(T0, "go"),
      ),
    );
    expect(s.title).toBe("my own name");
  });

  it("a later ai-title does not overwrite a custom title", () => {
    const s = assembleFromText(
      jsonl(
        { type: "custom-title", customTitle: "my own name" },
        { type: "ai-title", aiTitle: "model guess" },
        prompt(T0, "go"),
      ),
    );
    expect(s.title).toBe("my own name");
  });

  it("record types observed 2026-08-12 are known, not drift", () => {
    const s = assembleFromText(
      jsonl(
        prompt(T0, "go"),
        { type: "mode", mode: "normal" },
        { type: "permission-mode", permissionMode: "default" },
        { type: "pr-link", prNumber: 1 },
        { type: "worktree-state" },
        { type: "system", subtype: "model_refusal_fallback" },
      ),
    );
    expect(s.unrecognizedByType).toEqual({});
  });

  it("captures title, model, branch, version, session bounds", () => {
    const s = assembleFromText(
      jsonl(
        { type: "ai-title", aiTitle: "Fix the flaky test" },
        prompt(T0, "go"),
        assistant(T1),
        { type: "attachment", timestamp: T2 },
        { type: "totally-new-record-kind", timestamp: T2 },
      ),
    );
    expect(s.title).toBe("Fix the flaky test");
    expect(s.model).toBe("claude-opus-5");
    expect(s.gitBranch).toBe("main");
    expect(s.ccVersion).toBe("2.1.0");
    expect(s.attachmentCount).toBe(1);
    expect(s.unrecognizedByType["totally-new-record-kind"]).toBe(1);
    expect(s.startedAt).toBe(Date.parse(T0));
    expect(s.endedAt).toBe(Date.parse(T2));
  });

  it("turn boundaries: previous turn ends at the last record before the next prompt", () => {
    const s = assembleFromText(
      jsonl(prompt(T0, "first"), assistant(T1), prompt(T4, "second"), assistant(`${T4}`)),
    );
    expect(s.turns).toHaveLength(2);
    expect(s.turns[0]!.endedAt).toBe(Date.parse(T1));
    expect(s.turns[1]!.startedAt).toBe(Date.parse(T4));
  });

  it("counts malformed lines via assembleFromText", () => {
    const text = `${JSON.stringify(prompt(T0, "go"))}\n{broken json\n${JSON.stringify(assistant(T1))}`;
    expect(assembleFromText(text).malformedLines).toBe(1);
  });

  it("empty input throws — silent-empty is the classic ingestion lie", () => {
    expect(() => assembleSession([])).toThrow(/empty transcript/);
    expect(() => assembleFromText("")).toThrow();
  });
});
