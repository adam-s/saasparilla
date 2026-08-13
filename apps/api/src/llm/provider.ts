// The provider seam (IMPLEMENTATION §Phase 12). One interface, three adapters,
// and a resolver — so every feature above this line is written once and the
// question "is there an LLM here" is answered in exactly one place.
//
// The default is the claude-cli shim: plan-billed, no key, no API spend. The
// SDK path exists for parity with how most products would do it; the mock is
// what every test uses, because a test that needs a model is not a test.

/** What a completion costs and where it came from. `costUsd` is NOTIONAL on
 *  plan-billed providers — recorded to show the shape of cost tracking, not to
 *  bill anyone (and on the CLI it is dominated by that tool's own cached
 *  system prompt, not by our text). */
export interface Completion {
  text: string;
  /** Present only when the call was made with a schema. */
  structured?: unknown;
  costUsd: number | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface CompleteOptions {
  /** A JSON Schema. Providers enforce it natively; callers still validate,
   *  because "the provider promised" is not a check. */
  schema?: Record<string, unknown>;
  /** Wall-clock ceiling for the whole call. */
  timeoutMs?: number;
}

export interface LlmProvider {
  readonly name: ProviderName;
  complete(prompt: string, options?: CompleteOptions): Promise<Completion>;
}

export type ProviderName = "claude-cli" | "anthropic-api" | "none";

/** Thrown for every provider failure, so callers handle ONE error type and the
 *  audit row records one shape. `retriable` separates "the model was busy"
 *  from "the prompt was rejected" — only the first is worth a second call. */
export class LlmError extends Error {
  constructor(
    message: string,
    readonly retriable: boolean = false,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

/** LLM_PROVIDER wins; otherwise `claude` on PATH, else a key, else none.
 *
 *  Auto-detection is deliberately conservative: it reports a provider only
 *  when this process can actually reach one, because `GET /metadata/features`
 *  drives whether the web app renders the digest and Ask panels at all. A flag
 *  that promises a capability the server cannot deliver is worse than no flag.
 *
 *  `hasBinary` is injected so the resolver is testable without a PATH search;
 *  the API passes the real probe from `claude-cli.provider.ts`.
 */
export function resolveProvider(
  env: NodeJS.ProcessEnv = process.env,
  hasBinary: (name: string) => boolean = () => false,
): ProviderName {
  const explicit = env["LLM_PROVIDER"];
  if (explicit === "claude-cli" || explicit === "anthropic-api" || explicit === "none")
    return explicit;
  // An unrecognised value is a configuration mistake, not a request for
  // auto-detection: falling through would silently enable a provider the
  // operator did not name.
  if (explicit !== undefined && explicit !== "") return "none";

  if (hasBinary("claude")) return "claude-cli";
  if ((env["ANTHROPIC_API_KEY"] ?? "") !== "") return "anthropic-api";
  return "none";
}
