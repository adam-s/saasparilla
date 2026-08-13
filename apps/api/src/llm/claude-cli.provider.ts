// The default provider: `claude -p … --output-format json`, plan-billed.
//
// Every field read below was MEASURED against the real CLI on 2026-08-13 and
// is written down in .agents/reference/anthropic-conventions.md. Two of those
// measurements would have been wrong if guessed, and both are load-bearing:
//
//  * `is_error` can be true on EXIT 0 — execFile does not throw, so a failed
//    call would otherwise be parsed as a successful one with junk text;
//  * `--json-schema` puts a PARSED object in `structured_output` and leaves
//    `result` a string, with `stop_reason: "tool_use"`. Structured output is
//    forced tool-use in the transport, which is exactly what §T12.2 asks for.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { CompleteOptions, Completion, LlmProvider } from "./provider.ts";
import { LlmError } from "./provider.ts";

const run = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 180_000;
const MAX_BUFFER = 8 * 1024 * 1024;
export const CLI_MODEL = "claude-sonnet-5";

/** The child must not inherit ELECTRON_RUN_AS_NODE: with it set, the CLI's own
 *  launcher re-execs as bare node and the process never starts properly. A
 *  documented gotcha, and invisible until it bites. */
function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  delete copy["ELECTRON_RUN_AS_NODE"];
  return copy;
}

/** Fence-strip then brace-slice. The CLI returns prose around JSON often
 *  enough that a bare JSON.parse is a coin flip; this is the pattern proven in
 *  ~/Projects/job-hunter/scripts/extract-facets.mjs. Only needed on the
 *  no-schema path — with a schema the object arrives already parsed. */
export function extractJson(text: string): unknown {
  let body = (text ?? "").trim();
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced?.[1] !== undefined) body = fenced[1].trim();
  const open = body.indexOf("{");
  const close = body.lastIndexOf("}");
  if (open >= 0 && close > open) body = body.slice(open, close + 1);
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

interface CliEnvelope {
  is_error?: boolean;
  api_error_status?: unknown;
  subtype?: string;
  result?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; output_tokens?: number };
  modelUsage?: Record<string, unknown>;
}

/** Which model actually ran. `modelUsage` is keyed by model id and holds MORE
 *  than the one requested — the CLI uses haiku for internal steps — so the
 *  audit records every id rather than the one we asked for, which would be a
 *  claim about the transport we cannot support. */
export function modelsUsed(envelope: CliEnvelope): string | null {
  const ids = Object.keys(envelope.modelUsage ?? {});
  return ids.length === 0 ? null : ids.sort().join(",");
}

/** The spawn, as a seam. Injected in tests so the envelope-handling branches —
 *  especially "is_error true on exit 0" — are exercised without a real model
 *  call. The DEFAULT is the real execFile, so production has no test scaffold
 *  in its path. */
export type CliRunner = (
  argv: string[],
  options: { maxBuffer: number; timeout: number; env: NodeJS.ProcessEnv },
) => Promise<{ stdout: string }>;

const realRunner: CliRunner = (argv, options) => run("claude", argv, options);

export class ClaudeCliProvider implements LlmProvider {
  readonly name = "claude-cli" as const;

  constructor(
    private readonly model: string = CLI_MODEL,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly runner: CliRunner = realRunner,
  ) {}

  async complete(prompt: string, options: CompleteOptions = {}): Promise<Completion> {
    const argv = ["-p", prompt, "--model", this.model, "--output-format", "json"];
    if (options.schema !== undefined) argv.push("--json-schema", JSON.stringify(options.schema));

    let stdout: string;
    try {
      ({ stdout } = await this.runner(argv, {
        maxBuffer: MAX_BUFFER,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        env: childEnv(this.env),
      }));
    } catch (error) {
      // A timeout or a non-zero exit. Both are worth retrying once at the
      // caller's discretion; neither says the prompt was bad.
      throw new LlmError(`claude CLI failed: ${(error as Error).message}`, true);
    }

    let envelope: CliEnvelope;
    try {
      envelope = JSON.parse(stdout) as CliEnvelope;
    } catch {
      throw new LlmError(`claude CLI returned unparseable output: ${stdout.slice(0, 200)}`, true);
    }

    // THE check that exit code 0 does not make for us.
    if (envelope.is_error === true)
      throw new LlmError(
        `claude CLI reported an error (${envelope.subtype ?? "unknown"}, api status ` +
          `${String(envelope.api_error_status ?? "none")})`,
        true,
      );

    return {
      text: envelope.result ?? "",
      structured: envelope.structured_output,
      costUsd: envelope.total_cost_usd ?? null,
      model: modelsUsed(envelope),
      inputTokens: envelope.usage?.input_tokens ?? null,
      outputTokens: envelope.usage?.output_tokens ?? null,
    };
  }
}
