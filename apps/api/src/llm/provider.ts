// Which LLM provider (if any) this process can reach. M3 resolves "none"
// unconditionally: no provider is implemented yet, and a feature flag that
// promises a capability the server cannot deliver is worse than no flag —
// the web app would render panels whose endpoints answer 503.
//
// M8 replaces the body with the real resolution documented in 03-api.md:
// LLM_PROVIDER override → `claude` on PATH (claude-cli, plan-billed) →
// ANTHROPIC_API_KEY (anthropic-api) → none. The signature does not change.

export type ProviderName = "claude-cli" | "anthropic-api" | "none";

export function resolveProvider(): ProviderName {
  return "none";
}
