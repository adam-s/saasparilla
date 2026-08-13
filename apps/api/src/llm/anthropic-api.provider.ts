// The keyed provider. Optional by design: the default path is the plan-billed
// CLI, and this exists so the three provider states in the M8 gate are real
// rather than two states and a flag that lies.
//
// Honest limit, stated rather than glossed: this repo has no ANTHROPIC_API_KEY
// and the runbook forbids paid calls, so this adapter is exercised by unit
// tests against an injected client and has never made a live request. The
// client is injectable for exactly that reason — see the M6 lesson about fakes
// that only agree with themselves. What the tests DO pin is our half of the
// contract: which SDK call we make, how forced tool-use is requested, and how
// every response shape maps onto `Completion`.
import Anthropic from "@anthropic-ai/sdk";
import type { CompleteOptions, Completion, LlmProvider } from "./provider.ts";
import { LlmError } from "./provider.ts";

export const API_MODEL = "claude-sonnet-5";
const MAX_TOKENS = 2048;
/** The schema is delivered as a single forced tool. Naming it here (rather
 *  than per-call) keeps the response-parsing branch below unambiguous. */
const SCHEMA_TOOL = "emit_result";

/** Just the surface we use, so a test can supply a fake without constructing a
 *  real client, and so an SDK method rename fails at compile time here rather
 *  than at runtime in production. */
export interface MessagesClient {
  messages: {
    create(body: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
  };
}

export class AnthropicApiProvider implements LlmProvider {
  readonly name = "anthropic-api" as const;

  constructor(
    private readonly client: MessagesClient,
    private readonly model: string = API_MODEL,
  ) {}

  /** Builds a real client. Separate from the constructor so tests never need a
   *  key and never risk a live request. */
  static fromEnv(env: NodeJS.ProcessEnv = process.env, model: string = API_MODEL) {
    const apiKey = env["ANTHROPIC_API_KEY"] ?? "";
    if (apiKey === "") throw new LlmError("ANTHROPIC_API_KEY is not set");
    return new AnthropicApiProvider(new Anthropic({ apiKey }), model);
  }

  async complete(prompt: string, options: CompleteOptions = {}): Promise<Completion> {
    const body: Anthropic.MessageCreateParamsNonStreaming = {
      model: this.model,
      max_tokens: MAX_TOKENS,
      messages: [{ role: "user", content: prompt }],
    };
    if (options.schema !== undefined) {
      // Forced tool-use is how a schema is enforced on this path. The CLI does
      // the same thing behind `--json-schema` (its stop_reason comes back
      // `tool_use`), so both providers give the caller the same guarantee.
      body.tools = [
        {
          name: SCHEMA_TOOL,
          description: "Return the result in this exact shape.",
          input_schema: options.schema as Anthropic.Tool.InputSchema,
        },
      ];
      body.tool_choice = { type: "tool", name: SCHEMA_TOOL, disable_parallel_tool_use: true };
    }

    let message: Anthropic.Message;
    try {
      message = await this.client.messages.create(body);
    } catch (error) {
      // 429s and 5xx are worth another attempt; a 400 is our bug and is not.
      const status = (error as { status?: number }).status;
      const retriable = status === undefined || status === 429 || status >= 500;
      throw new LlmError(`Anthropic API failed: ${(error as Error).message}`, retriable);
    }

    let text = "";
    let structured: unknown;
    for (const block of message.content) {
      if (block.type === "text") text += block.text;
      else if (block.type === "tool_use" && block.name === SCHEMA_TOOL) structured = block.input;
    }
    if (options.schema !== undefined && structured === undefined)
      throw new LlmError(
        `the model returned no ${SCHEMA_TOOL} call (stop_reason ${message.stop_reason ?? "none"})`,
        true,
      );

    return {
      text,
      structured,
      // Cost is not in the response — the SDK reports tokens, and turning those
      // into dollars would mean a second price table beside packages/core's.
      // Left null rather than guessed; the token counts are the real record.
      costUsd: null,
      model: message.model ?? this.model,
      inputTokens: message.usage?.input_tokens ?? null,
      outputTokens: message.usage?.output_tokens ?? null,
    };
  }
}
