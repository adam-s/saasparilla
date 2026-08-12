// Complexity: classifySession O(tool calls + turns), single pass per rule.
// The precedence order (delegation → one-shot → thrash → correction-loop →
// explore-heavy → hand-holding → other) is itself under test: first match
// wins, so a session matching two rules must classify as the earlier one.
import { describe, expect, it } from "vitest";
import { classifySession } from "../shape.ts";
import type { AssembledSession, AssembledToolCall, AssembledTurn } from "../types.ts";

let nextId = 0;
const call = (name: string, over: Partial<AssembledToolCall> = {}): AssembledToolCall => ({
  id: `toolu_${nextId++}`,
  name,
  filePath: null,
  startedAt: 0,
  durationMs: 100,
  isError: false,
  ...over,
});

const MIN = 60_000;
const turn = (
  idx: number,
  toolCalls: AssembledToolCall[],
  over: Partial<AssembledTurn> = {},
): AssembledTurn => ({
  idx,
  promptUuid: null,
  promptChars: 40,
  startedAt: idx * 10 * MIN,
  endedAt: idx * 10 * MIN + 5 * MIN,
  inputTokens: 100,
  outputTokens: 50,
  toolCalls,
  ...over,
});

const session = (turns: AssembledTurn[], over: Partial<AssembledSession> = {}): AssembledSession => ({
  sessionId: "s",
  title: null,
  model: "claude-opus-5",
  gitBranch: null,
  ccVersion: null,
  startedAt: 0,
  endedAt: 1,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  turns,
  sidechainToolCalls: 0,
  attachmentCount: 0,
  malformedLines: 0,
  unrecognizedByType: {},
  ...over,
});

describe("classifySession", () => {
  it("delegation: any Agent/Task/Workflow call", () => {
    const r = classifySession(session([turn(0, [call("Read"), call("Agent")])]));
    expect(r.shape).toBe("delegation");
    expect(r.evidence[0]).toContain("1 call to Agent");
  });

  it("one-shot: 1 turn, ≥1 call, zero errors", () => {
    const r = classifySession(session([turn(0, [call("Bash"), call("Edit")])]));
    expect(r.shape).toBe("one-shot");
  });

  it("thrash via repeated edits to one file in one turn", () => {
    const edits = [1, 2, 3].map(() => call("Edit", { filePath: "/a/b.ts" }));
    const r = classifySession(session([turn(0, edits), turn(1, [])]));
    expect(r.shape).toBe("thrash");
    expect(r.evidence[0]).toContain("/a/b.ts");
  });

  it("thrash-by-file cannot fire without file_path (no guessing)", () => {
    const edits = [1, 2, 3].map(() => call("Edit")); // filePath null
    const r = classifySession(session([turn(0, edits), turn(1, [call("Edit")])]));
    expect(r.shape).not.toBe("thrash");
  });

  it("thrash via error rate ≥25% (min 4 calls)", () => {
    const calls = [call("Bash", { isError: true }), call("Bash"), call("Bash"), call("Bash")];
    const r = classifySession(session([turn(0, calls), turn(1, [])]));
    expect(r.shape).toBe("thrash");
  });

  it("correction-loop: ≥3 turns, ≥50% fast follow-ups", () => {
    const t0 = turn(0, [call("Edit")]);
    const t1 = turn(1, [call("Edit")], { startedAt: t0.endedAt! + MIN }); // fast
    const t2 = turn(2, [call("Edit")], { startedAt: t1.endedAt! + MIN }); // fast
    t1.endedAt = t1.startedAt + 5 * MIN;
    t2.endedAt = t2.startedAt + 5 * MIN;
    const r = classifySession(session([t0, t1, t2]));
    expect(r.shape).toBe("correction-loop");
  });

  it("explore-heavy: ≥60% read-category calls (min 5)", () => {
    const calls = [call("Read"), call("Grep"), call("Glob"), call("WebSearch"), call("Bash")];
    const r = classifySession(session([turn(0, calls.slice(0, 3)), turn(1, calls.slice(3))]));
    expect(r.shape).toBe("explore-heavy");
  });

  it("hand-holding: ≥6 turns, <2 calls per turn", () => {
    const turns = [0, 1, 2, 3, 4, 5].map((i) =>
      turn(i, i % 2 === 0 ? [call("Bash")] : [], { startedAt: i * 10 * MIN }),
    );
    const r = classifySession(session(turns));
    expect(r.shape).toBe("hand-holding");
  });

  it("other: nothing fires", () => {
    const r = classifySession(session([turn(0, [call("Bash", { isError: true })]), turn(1, [])]));
    expect(r.shape).toBe("other");
  });

  describe("precedence order is load-bearing", () => {
    it("delegation beats one-shot", () => {
      const r = classifySession(session([turn(0, [call("Task")])]));
      expect(r.shape).toBe("delegation");
    });

    it("thrash beats correction-loop", () => {
      const edits = [1, 2, 3].map(() => call("Edit", { filePath: "/x.ts" }));
      const t0 = turn(0, edits);
      const t1 = turn(1, [call("Edit")], { startedAt: t0.endedAt! + MIN });
      const t2 = turn(2, [call("Edit")], { startedAt: t0.endedAt! + 11 * MIN });
      const r = classifySession(session([t0, t1, t2]));
      expect(r.shape).toBe("thrash");
    });

    it("correction-loop beats explore-heavy", () => {
      const reads = () => [call("Read"), call("Grep")];
      const t0 = turn(0, reads());
      const t1 = turn(1, reads(), { startedAt: t0.endedAt! + MIN });
      const t2 = turn(2, reads(), { startedAt: t1.startedAt + 6 * MIN });
      t1.endedAt = t1.startedAt + 5 * MIN;
      t2.endedAt = t2.startedAt + 5 * MIN;
      const r = classifySession(session([t0, t1, t2]));
      expect(r.shape).toBe("correction-loop");
    });
  });
});
