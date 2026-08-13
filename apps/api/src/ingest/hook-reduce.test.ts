// The privacy boundary of the hook path. These assertions are the reason the
// reduction is a pure module: M6's Python scrubber must agree with it, and
// "no body ever reaches storage" has to be checkable, not asserted in prose.
import { describe, expect, it } from "vitest";
import { BODY_FIELDS, deriveInsertId, reduceHookPayload, stripBodies } from "./hook-reduce.ts";


const postToolUse = {
  hook_event_name: "PostToolUse",
  session_id: "sess-1",
  prompt_id: "prompt-1",
  transcript_path: "/Users/someone/.claude/projects/-Users-someone-secret/abc.jsonl",
  cwd: "/Users/someone/secret",
  permission_mode: "default",
  tool_name: "Bash",
  tool_use_id: "toolu_abc",
  timestamp: "2026-08-12T17:00:00.000Z",
  tool_input: { command: "cat ~/.aws/credentials" },
  tool_output: "AKIAIOSFODNN7EXAMPLE",
};

describe("reduceHookPayload", () => {
  it("drops every body field", () => {
    const reduced = reduceHookPayload(postToolUse)!;
    // key-exact, not substring: `prompt_id` is a kept structural field and
    // would false-positive against the `prompt` body field
    const keys = Object.keys(reduced.payload);
    for (const field of BODY_FIELDS) expect(keys).not.toContain(field);
    const serialized = JSON.stringify(reduced.payload);
    expect(serialized).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(serialized).not.toContain("credentials");
  });

  it("keeps the structural fields", () => {
    const reduced = reduceHookPayload(postToolUse)!;
    expect(reduced.payload).toMatchObject({
      hook_event_name: "PostToolUse",
      session_id: "sess-1",
      tool_name: "Bash",
      tool_use_id: "toolu_abc",
      permission_mode: "default",
    });
  });

  it("keeps only the transcript basename, not the path", () => {
    const reduced = reduceHookPayload(postToolUse)!;
    expect(reduced.payload["transcript_file"]).toBe("abc.jsonl");
    expect(JSON.stringify(reduced.payload)).not.toContain("-Users-someone-secret");
  });

  it("strips a user_prompt body on UserPromptSubmit", () => {
    const reduced = reduceHookPayload({
      hook_event_name: "UserPromptSubmit",
      session_id: "s",
      prompt_id: "p1",
      user_prompt: "my secret business plan",
    })!;
    expect(JSON.stringify(reduced)).not.toContain("secret business plan");
    expect(reduced.type).toBe("hook.userPromptSubmit");
  });

  it("strips last_assistant_message on Stop", () => {
    const reduced = reduceHookPayload({
      hook_event_name: "Stop",
      session_id: "s",
      prompt_id: "p1",
      stop_reason: "end_turn",
      last_assistant_message: "here is the private answer",
    })!;
    expect(JSON.stringify(reduced)).not.toContain("private answer");
    expect(reduced.payload["stop_reason"]).toBe("end_turn");
  });

  it("returns null for a non-hook JSON body (never throws)", () => {
    expect(reduceHookPayload({ anything: true })).toBeNull();
    expect(reduceHookPayload({ hook_event_name: "SomeFutureHook" })).toBeNull();
  });
});

describe("deriveInsertId", () => {
  it("PostToolUse keys on tool_use_id", () => {
    expect(deriveInsertId(postToolUse)).toBe("toolu_abc");
  });

  it("Stop keys on session:prompt:stop", () => {
    expect(
      deriveInsertId({ hook_event_name: "Stop", session_id: "s1", prompt_id: "p1" }),
    ).toBe("s1:p1:stop");
  });

  it("UserPromptSubmit keys on prompt", () => {
    expect(deriveInsertId({ hook_event_name: "UserPromptSubmit", prompt_id: "p9" })).toBe(
      "p9:prompt",
    );
  });

  it("SessionStart buckets by minute so redelivery dedupes", () => {
    const a = deriveInsertId({
      hook_event_name: "SessionStart",
      session_id: "s",
      timestamp: "2026-08-12T17:00:10Z",
    });
    const sameMinute = deriveInsertId({
      hook_event_name: "SessionStart",
      session_id: "s",
      timestamp: "2026-08-12T17:00:50Z",
    });
    const nextMinute = deriveInsertId({
      hook_event_name: "SessionStart",
      session_id: "s",
      timestamp: "2026-08-12T17:01:10Z",
    });
    expect(a).toBe(sameMinute);
    expect(a).not.toBe(nextMinute);
  });

  it("is stable under redelivery of the identical payload", () => {
    expect(deriveInsertId(postToolUse)).toBe(deriveInsertId({ ...postToolUse }));
  });
});

describe("stripBodies", () => {
  it("leaves the input untouched — the caller's object is not ours to edit", () => {
    const input = { keep: 1, prompt: "text" };
    stripBodies(input);
    expect(input).toEqual({ keep: 1, prompt: "text" });
  });
});
