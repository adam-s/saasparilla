// What every test uses. A test that needs a live model is not a test — it is a
// smoke check with a flaky dependency, and it belongs in the acceptance run
// (where M8 spends its handful of sanctioned live calls) rather than in a
// suite that has to pass a thousand times.
//
// This mock pins OUR contract, not the CLI's: it answers with whatever it was
// scripted to answer, so a feature's own logic — prompt assembly, schema
// validation, the audit row, the failure path — is exercised end to end. The
// CLI's real contract is pinned separately by the live smoke, because a fake
// can only ever agree with itself (the M6 lesson).
import type { CompleteOptions, Completion, LlmProvider, ProviderName } from "./provider.ts";
import { LlmError } from "./provider.ts";

export interface MockScript {
  /** Returned verbatim as `text`. */
  text?: string;
  /** Returned as `structured` when the caller passed a schema. */
  structured?: unknown;
  /** Thrown instead of answering. */
  error?: LlmError;
  costUsd?: number | null;
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
}

export class MockProvider implements LlmProvider {
  readonly name: ProviderName = "claude-cli";
  /** Every prompt it was asked, in order — so a test can assert what the
   *  feature actually sent rather than trusting that it sent something. */
  readonly calls: { prompt: string; options: CompleteOptions }[] = [];
  private queue: MockScript[] = [];

  constructor(...scripts: MockScript[]) {
    this.queue = [...scripts];
  }

  push(...scripts: MockScript[]): void {
    this.queue.push(...scripts);
  }

  async complete(prompt: string, options: CompleteOptions = {}): Promise<Completion> {
    this.calls.push({ prompt, options });
    const script = this.queue.shift();
    // An unscripted call is a test bug, and a silent default answer would hide
    // an extra model call — exactly the thing /ask's "one call per ask" cap
    // exists to prevent.
    if (script === undefined)
      throw new Error(`MockProvider: unscripted call #${this.calls.length}: ${prompt.slice(0, 80)}`);
    if (script.error !== undefined) throw script.error;
    return {
      text: script.text ?? "",
      structured: script.structured,
      costUsd: script.costUsd ?? 0,
      model: script.model ?? "mock-model",
      inputTokens: script.inputTokens ?? 100,
      outputTokens: script.outputTokens ?? 50,
    };
  }
}
