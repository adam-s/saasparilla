// The two real adapters, against injected transports.
//
// These pin OUR half of each contract — which call we make, how a schema is
// requested, how every response shape maps onto `Completion`. They cannot pin
// the vendors' halves; that is what the M8 live smoke is for, and the
// distinction is the M6 lesson (a fake that only agrees with itself passes
// while the real dependency rejects the call).
import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { AnthropicApiProvider, type MessagesClient } from "./anthropic-api.provider.ts";
import { ClaudeCliProvider, type CliRunner } from "./claude-cli.provider.ts";
import { LlmError } from "./provider.ts";

/** An envelope shaped like the real one — every field name here was measured
 *  against the live CLI, not invented (.agents/reference/anthropic-conventions.md). */
const envelope = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    api_error_status: null,
    result: "the answer",
    stop_reason: "end_turn",
    total_cost_usd: 0.22,
    usage: { input_tokens: 2, output_tokens: 209 },
    modelUsage: { "claude-sonnet-5": {} },
    ...over,
  });

const cliReturning = (stdout: string) => {
  const argv: string[] = [];
  const runner: CliRunner = async (called) => {
    argv.length = 0;
    argv.push(...called);
    return { stdout };
  };
  return { runner, argv };
};

describe("ClaudeCliProvider", () => {
  it("throws when the envelope says is_error, even though the CLI exited 0", async () => {
    // THE measurement that would have been wrong if guessed. execFile does not
    // throw on a zero exit, so without this check a failed call is parsed as a
    // successful one and its junk `result` is handed to the caller as an answer.
    const { runner } = cliReturning(
      envelope({ is_error: true, subtype: "error_during_execution", api_error_status: 529 }),
    );
    await expect(new ClaudeCliProvider("m", {}, runner).complete("q")).rejects.toThrow(
      /reported an error/,
    );
  });

  it("passes a schema as --json-schema and returns structured_output parsed", async () => {
    const { runner, argv } = cliReturning(
      envelope({
        result: '{"metrics":["sessions.count"]}',
        structured_output: { metrics: ["sessions.count"] },
        stop_reason: "tool_use",
      }),
    );
    const schema = { type: "object" };
    const result = await new ClaudeCliProvider("m", {}, runner).complete("q", { schema });

    expect(argv).toContain("--json-schema");
    expect(argv[argv.indexOf("--json-schema") + 1]).toBe(JSON.stringify(schema));
    // The PARSED object, not the string — the string is still in `text`.
    expect(result.structured).toEqual({ metrics: ["sessions.count"] });
    expect(result.text).toBe('{"metrics":["sessions.count"]}');
  });

  it("omits --json-schema entirely when no schema is asked for", async () => {
    const { runner, argv } = cliReturning(envelope());
    const result = await new ClaudeCliProvider("m", {}, runner).complete("q");
    expect(argv).not.toContain("--json-schema");
    expect(result).toMatchObject({ text: "the answer", inputTokens: 2, outputTokens: 209 });
  });

  it("strips ELECTRON_RUN_AS_NODE from the child environment", async () => {
    // With it set, the CLI's launcher re-execs as bare node and never starts.
    // Invisible until it bites, so it is pinned here.
    let seen: NodeJS.ProcessEnv = {};
    const runner: CliRunner = async (_argv, options) => {
      seen = options.env;
      return { stdout: envelope() };
    };
    await new ClaudeCliProvider("m", { ELECTRON_RUN_AS_NODE: "1", PATH: "/bin" }, runner).complete(
      "q",
    );
    expect(seen["ELECTRON_RUN_AS_NODE"]).toBeUndefined();
    expect(seen["PATH"]).toBe("/bin");
  });

  it("treats unparseable output as a retriable failure", async () => {
    const { runner } = cliReturning("not json");
    await expect(new ClaudeCliProvider("m", {}, runner).complete("q")).rejects.toMatchObject({
      retriable: true,
    });
  });
});

const message = (over: Partial<Anthropic.Message>): Anthropic.Message =>
  ({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5",
    content: [],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 11, output_tokens: 7 },
    ...over,
  }) as Anthropic.Message;

const clientReturning = (result: Anthropic.Message | Error): MessagesClient & { body: unknown } => {
  const captured: { body: unknown } = { body: undefined };
  return {
    get body() {
      return captured.body;
    },
    messages: {
      create: vi.fn(async (body: unknown) => {
        captured.body = body;
        if (result instanceof Error) throw result;
        return result;
      }),
    },
  } as MessagesClient & { body: unknown };
};

describe("AnthropicApiProvider", () => {
  it("sends a plain message when no schema is asked for", async () => {
    const client = clientReturning(
      message({ content: [{ type: "text", text: "hello", citations: null }] }),
    );
    const result = await new AnthropicApiProvider(client).complete("hi");

    const body = client.body as Anthropic.MessageCreateParamsNonStreaming;
    expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
    // No tools at all — a schema-less call must not force a tool the caller
    // never asked for, or every answer arrives as JSON.
    expect(body.tools).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
    expect(result).toMatchObject({ text: "hello", inputTokens: 11, outputTokens: 7 });
  });

  it("requests a schema as a single FORCED tool and returns its input", async () => {
    const client = clientReturning(
      message({
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "emit_result",
            input: { metrics: ["a"] },
            caller: { type: "direct" },
          },
        ],
        stop_reason: "tool_use",
      }),
    );
    const schema = { type: "object", properties: { metrics: { type: "array" } } };
    const result = await new AnthropicApiProvider(client).complete("q", { schema });

    const body = client.body as Anthropic.MessageCreateParamsNonStreaming;
    expect(body.tools).toHaveLength(1);
    expect(body.tools?.[0]).toMatchObject({ name: "emit_result", input_schema: schema });
    // FORCED, and parallel use disabled: "one tool call" is the guarantee the
    // caller's schema validation rests on.
    expect(body.tool_choice).toEqual({
      type: "tool",
      name: "emit_result",
      disable_parallel_tool_use: true,
    });
    expect(result.structured).toEqual({ metrics: ["a"] });
  });

  it("fails when a schema was asked for and no tool call came back", async () => {
    // Returning text here instead of throwing would hand the caller
    // `structured: undefined` and make a refusal look like an empty result.
    const client = clientReturning(
      message({ content: [{ type: "text", text: "I'd rather not", citations: null }] }),
    );
    await expect(
      new AnthropicApiProvider(client).complete("q", { schema: { type: "object" } }),
    ).rejects.toThrow(LlmError);
  });

  it("marks 429 and 5xx retriable, and 4xx not", async () => {
    const withStatus = (status: number) => Object.assign(new Error("boom"), { status });
    const attempt = async (status: number) => {
      try {
        await new AnthropicApiProvider(clientReturning(withStatus(status))).complete("q");
        return null;
      } catch (error) {
        return (error as LlmError).retriable;
      }
    };
    expect(await attempt(429)).toBe(true);
    expect(await attempt(503)).toBe(true);
    // Our bug, not the model's mood: retrying a 400 just spends the call again.
    expect(await attempt(400)).toBe(false);
  });

  it("refuses to build from env without a key", () => {
    expect(() => AnthropicApiProvider.fromEnv({})).toThrow(LlmError);
    expect(() => AnthropicApiProvider.fromEnv({ ANTHROPIC_API_KEY: "" })).toThrow(LlmError);
  });
});
