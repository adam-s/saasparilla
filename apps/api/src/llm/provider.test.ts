// The resolver and the CLI envelope parsing — pure logic, no process spawned.
//
// These matter more than their size suggests: `resolveProvider` decides what
// `GET /metadata/features` tells the web app, and the web app renders the
// digest and Ask panels on that answer alone. A resolver that says yes when
// the process cannot reach a model produces two panels whose endpoints 503.
import { describe, expect, it } from "vitest";
import { modelsUsed } from "./claude-cli.provider.ts";
import { extractJson, resolveProvider } from "./provider.ts";

const no = () => false;
const yes = () => true;

describe("resolveProvider", () => {
  it("honours an explicit LLM_PROVIDER over any detection", () => {
    // Explicitly none, with the binary present: the operator's word wins.
    expect(resolveProvider({ LLM_PROVIDER: "none" }, yes)).toBe("none");
    // Explicitly the API path, with no key: still what was asked for. The
    // provider itself fails loudly at construction rather than here.
    expect(resolveProvider({ LLM_PROVIDER: "anthropic-api" }, no)).toBe("anthropic-api");
    expect(resolveProvider({ LLM_PROVIDER: "claude-cli" }, no)).toBe("claude-cli");
  });

  it("treats an unrecognised LLM_PROVIDER as none, not as auto-detect", () => {
    // A typo must not silently enable a provider the operator did not name.
    expect(resolveProvider({ LLM_PROVIDER: "claude_cli" }, yes)).toBe("none");
    expect(resolveProvider({ LLM_PROVIDER: "openai" }, yes)).toBe("none");
  });

  it("auto-detects the CLI first, then a key, then none", () => {
    expect(resolveProvider({}, yes)).toBe("claude-cli");
    expect(resolveProvider({ ANTHROPIC_API_KEY: "sk-test" }, no)).toBe("anthropic-api");
    expect(resolveProvider({}, no)).toBe("none");
    // The CLI outranks a key: it is the plan-billed path and costs nothing.
    expect(resolveProvider({ ANTHROPIC_API_KEY: "sk-test" }, yes)).toBe("claude-cli");
  });

  it("does not count an empty key or an empty override as set", () => {
    expect(resolveProvider({ ANTHROPIC_API_KEY: "" }, no)).toBe("none");
    expect(resolveProvider({ LLM_PROVIDER: "" }, no)).toBe("none");
    // …and an empty override still allows detection, since nothing was named.
    expect(resolveProvider({ LLM_PROVIDER: "" }, yes)).toBe("claude-cli");
  });
});

describe("extractJson", () => {
  it("parses bare JSON", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
  });

  it("strips a fenced block, with or without the json tag", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('```\n{"a":2}\n```')).toEqual({ a: 2 });
  });

  it("slices JSON out of surrounding prose", () => {
    expect(extractJson('Sure! Here you go:\n{"a":3}\nHope that helps.')).toEqual({ a: 3 });
  });

  it("returns null rather than throwing on garbage", () => {
    // The caller decides what a failed parse means; an exception here would
    // surface as a 500 on a question the user could simply rephrase.
    expect(extractJson("no json at all")).toBeNull();
    expect(extractJson("{not: valid}")).toBeNull();
    expect(extractJson("")).toBeNull();
  });
});

describe("modelsUsed", () => {
  it("reports EVERY model the envelope names, sorted", () => {
    // Measured behaviour: asking for sonnet-5 yields haiku beside it, because
    // the CLI runs internal steps on a cheaper model. Recording only the
    // requested model would be a claim about the transport we cannot support.
    expect(
      modelsUsed({ modelUsage: { "claude-sonnet-5": {}, "claude-haiku-4-5-20251001": {} } }),
    ).toBe("claude-haiku-4-5-20251001,claude-sonnet-5");
  });

  it("is null when the envelope names none", () => {
    expect(modelsUsed({})).toBeNull();
    expect(modelsUsed({ modelUsage: {} })).toBeNull();
  });
});
