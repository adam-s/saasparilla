// One place every model call goes through, so the audit row cannot be
// forgotten by a new feature: the only way to reach a provider from above this
// line is `call()`, and `call()` always writes a row — including on failure,
// which is the row you most want when someone asks why a digest is missing.
import { accessSync, constants } from "node:fs";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import type { Pool } from "pg";
import { PG_POOL } from "../db.ts";
import { ClaudeCliProvider } from "./claude-cli.provider.ts";
import { AnthropicApiProvider } from "./anthropic-api.provider.ts";
import type { CompleteOptions, Completion, LlmProvider, ProviderName } from "./provider.ts";
import { LLM_PROVIDER, LlmError, resolveProvider } from "./provider.ts";

/** Error text is diagnostic, never content — but a provider could echo the
 *  prompt into its message, so it is truncated on the way to storage. */
const MAX_ERROR = 500;

export interface CallContext {
  /** Which feature spent the call — 'digest' | 'ask'. Free text so a new
   *  feature is auditable without a migration. */
  feature: string;
  /** From packages/core/src/prompts.ts. Bumped whenever the wording changes. */
  promptVersion: string;
}

@Injectable()
export class LlmService {
  private readonly log = new Logger(LlmService.name);
  private readonly resolved: ProviderName;
  private readonly provider: LlmProvider | null;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    // Null in production (LlmModule registers it so) — the parameter exists for
    // tests, which either construct the service directly with a mock or
    // override LLM_PROVIDER to put one behind the whole application.
    // @Optional() keeps direct construction working with the argument omitted.
    @Optional() @Inject(LLM_PROVIDER) provider?: LlmProvider | null,
  ) {
    // An injected provider (the tests' mock) is authoritative — including its
    // own name, so a mocked run reports the provider it is pretending to be.
    if (provider !== undefined && provider !== null) {
      this.provider = provider;
      this.resolved = provider.name;
      return;
    }
    const named = resolveProvider(process.env, hasBinary);
    try {
      this.provider =
        named === "claude-cli"
          ? new ClaudeCliProvider()
          : named === "anthropic-api"
            ? AnthropicApiProvider.fromEnv()
            : null;
      this.resolved = named;
      // Say so, loudly and once. `resolveProvider` AUTO-DETECTS `claude` on
      // PATH, so a long-running dev API can spend plan-billed calls without
      // anyone choosing to — four calls in this repo's own audit table have no
      // deliberate command behind them. A process that can spend should say
      // that it can, at the moment it decides.
      if (this.provider !== null)
        this.log.warn(
          `LLM provider '${named}' is LIVE in this process — /ask and the digest will spend ` +
            "real plan-billed calls. Start with LLM_PROVIDER=none for verifier or demo runs.",
        );
    } catch (error) {
      // `LLM_PROVIDER=anthropic-api` with no key lands here. Degrading to
      // "none" rather than rethrowing is deliberate: an unbootable API is a
      // far worse answer to a misconfigured optional feature than a server
      // that runs with the two panels off. And it keeps the flag's meaning
      // exact — `llm` is true iff this process can actually REACH a provider,
      // which is what the web app renders on.
      this.log.error(`LLM_PROVIDER=${named} could not be initialised: ${(error as Error).message}`);
      this.provider = null;
      this.resolved = "none";
    }
  }

  /** What `GET /metadata/features` reports. `llm` is true iff this process can
   *  actually reach a provider — the flag drives whether the web app renders
   *  the panels at all, so it must never promise more than the server has. */
  get available(): boolean {
    return this.provider !== null;
  }
  get providerName(): ProviderName {
    return this.resolved;
  }

  async call(context: CallContext, prompt: string, options?: CompleteOptions): Promise<Completion> {
    if (this.provider === null)
      throw new LlmError(`no LLM provider is available (resolved '${this.resolved}')`);

    const started = Date.now();
    try {
      const completion = await this.provider.complete(prompt, options);
      await this.record(context, completion, Date.now() - started, null);
      return completion;
    } catch (error) {
      await this.record(context, null, Date.now() - started, (error as Error).message);
      throw error;
    }
  }

  private async record(
    context: CallContext,
    completion: Completion | null,
    latencyMs: number,
    error: string | null,
  ): Promise<void> {
    try {
      await this.pool.query(
        `insert into llm_calls
           (feature, prompt_version, provider, model, input_tokens, output_tokens,
            cost_usd, latency_ms, ok, error)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          context.feature,
          context.promptVersion,
          this.resolved,
          completion?.model ?? null,
          completion?.inputTokens ?? null,
          completion?.outputTokens ?? null,
          completion?.costUsd ?? null,
          latencyMs,
          error === null,
          error === null ? null : error.slice(0, MAX_ERROR),
        ],
      );
    } catch (writeError) {
      // The audit must not be able to fail the feature: a digest that was
      // generated but not logged is a worse outcome than a missing row, and an
      // exception here would replace the caller's real error with this one.
      this.log.error(`llm_calls insert failed: ${(writeError as Error).message}`);
    }
  }
}

/** PATH probe for the resolver — an executable file, not merely a name that
 *  exists, because a non-executable `claude` on PATH would resolve the
 *  provider and then fail every call. Lives here rather than in provider.ts so
 *  that module stays pure and its resolution logic testable without a disk. */
export function hasBinary(name: string): boolean {
  for (const dir of (process.env["PATH"] ?? "").split(":")) {
    if (dir === "") continue;
    try {
      accessSync(`${dir}/${name}`, constants.X_OK);
      return true;
    } catch {
      // not in this dir; keep looking
    }
  }
  return false;
}
