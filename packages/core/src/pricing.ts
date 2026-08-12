// Model → $/MTok table, keyed by model-id prefix (longest prefix wins so
// legacy ids can carry legacy rates). ESTIMATES ONLY — public list prices,
// verified 2026-08-12 against Anthropic's published pricing (see
// DECISIONS.md); plans may bill differently. Unknown model → null, never 0.

export interface ModelRates {
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok: number;
  cacheWritePerMTok: number;
}

const rates = (input: number, output: number): ModelRates => ({
  inputPerMTok: input,
  outputPerMTok: output,
  // published multipliers: cache read ≈0.1× input; cache write 1.25× input
  // (5-min TTL; the 1h TTL is 2× — we estimate with the common 5-min rate)
  cacheReadPerMTok: input * 0.1,
  cacheWritePerMTok: input * 1.25,
});

// Longest matching prefix wins: claude-opus-4-1 hits the legacy row, while
// claude-opus-5 / claude-opus-4-8 fall through to the family row.
const PRICING: ReadonlyArray<[prefix: string, rates: ModelRates]> = [
  ["claude-opus-4-1", rates(15, 75)],
  ["claude-opus-4-0", rates(15, 75)],
  ["claude-3-opus", rates(15, 75)],
  ["claude-opus", rates(5, 25)],
  ["claude-sonnet", rates(3, 15)],
  ["claude-3-5-sonnet", rates(3, 15)],
  ["claude-haiku", rates(1, 5)],
  ["claude-3-5-haiku", rates(1, 5)],
  ["claude-fable", rates(10, 50)],
  ["claude-mythos", rates(10, 50)],
];

export function ratesForModel(modelId: string | null): ModelRates | null {
  if (modelId === null || modelId === "") return null;
  let best: ModelRates | null = null;
  let bestLen = -1;
  for (const [prefix, r] of PRICING) {
    if (modelId.startsWith(prefix) && prefix.length > bestLen) {
      best = r;
      bestLen = prefix.length;
    }
  }
  return best;
}

export interface TokenCounts {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

/** Estimated USD cost, or null when the model is unknown (rendered "–"). */
export function estimateCostUsd(modelId: string | null, tokens: TokenCounts): number | null {
  const r = ratesForModel(modelId);
  if (r === null) return null;
  return (
    (tokens.inputTokens * r.inputPerMTok +
      tokens.outputTokens * r.outputPerMTok +
      tokens.cacheReadTokens * r.cacheReadPerMTok +
      tokens.cacheCreationTokens * r.cacheWritePerMTok) /
    1_000_000
  );
}
