// Complexity: ratesForModel O(table) linear scan with longest-prefix-wins —
// the table is a dozen rows, clarity beats a trie here. Rates verified
// 2026-08-12 against Anthropic's published pricing (see DECISIONS.md);
// unknown model → null (rendered "–"), never 0.
import { describe, expect, it } from "vitest";
import { estimateCostUsd, ratesForModel } from "../pricing.ts";

describe("ratesForModel", () => {
  it("maps current model families", () => {
    expect(ratesForModel("claude-opus-5")?.inputPerMTok).toBe(5);
    expect(ratesForModel("claude-sonnet-5")?.inputPerMTok).toBe(3);
    expect(ratesForModel("claude-haiku-4-5-20251001")?.inputPerMTok).toBe(1);
    expect(ratesForModel("claude-fable-5")?.inputPerMTok).toBe(10);
  });

  it("longest prefix wins: legacy opus keeps legacy rates", () => {
    expect(ratesForModel("claude-opus-4-1-20250805")?.inputPerMTok).toBe(15);
    expect(ratesForModel("claude-opus-4-8")?.inputPerMTok).toBe(5);
  });

  it("cache multipliers: read 0.1× input, write 1.25× input", () => {
    const r = ratesForModel("claude-opus-5")!;
    expect(r.cacheReadPerMTok).toBeCloseTo(0.5);
    expect(r.cacheWritePerMTok).toBeCloseTo(6.25);
  });

  it("unknown or missing model → null", () => {
    expect(ratesForModel("gpt-4o")).toBeNull();
    expect(ratesForModel(null)).toBeNull();
    expect(ratesForModel("")).toBeNull();
  });
});

describe("estimateCostUsd", () => {
  it("computes a blended estimate", () => {
    const cost = estimateCostUsd("claude-opus-5", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    });
    expect(cost).toBeCloseTo(30);
  });

  it("unknown model → null, never 0", () => {
    expect(
      estimateCostUsd("mystery-model", {
        inputTokens: 100,
        outputTokens: 100,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
      }),
    ).toBeNull();
  });
});
