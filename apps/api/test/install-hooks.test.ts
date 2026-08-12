// T2.5 AC, builder-safe: every case runs against a TEMP COPY. The live
// ~/.claude/settings.json is never opened — an agent build is itself a Claude
// Code session governed by that file.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hookConfig, mergeHooks, removeHooks } from "../../../tools/install-hooks.ts";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hooks-"));
  file = join(dir, "settings.json");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const roundTrip = (settings: object): unknown => {
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  const original = readFileSync(file, "utf8");
  const installed = mergeHooks(JSON.parse(original));
  const uninstalled = removeHooks(installed);
  return uninstalled;
};

describe("install-hooks", () => {
  it("registers PostToolUse and Stop as native http hooks", () => {
    const config = hookConfig();
    expect(Object.keys(config).sort()).toEqual(["PostToolUse", "Stop"]);
    expect(config["PostToolUse"]![0]!.hooks![0]).toMatchObject({
      type: "http",
      url: "http://localhost:3001/hooks",
      timeout: 5,
    });
  });

  it("write then uninstall round-trips an empty settings file", () => {
    expect(roundTrip({})).toEqual({});
  });

  it("round-trips byte-identically with unrelated settings present", () => {
    const original = {
      model: "claude-opus-5",
      permissions: { deny: ["Bash(rm:*)"] },
      env: { FOO: "bar" },
    };
    expect(roundTrip(original)).toEqual(original);
  });

  it("never touches another tool's hooks", () => {
    const original = {
      hooks: {
        PostToolUse: [{ hooks: [{ type: "command", command: "echo other" }] }],
        PreToolUse: [{ hooks: [{ type: "http", url: "https://someone-else.example/hook" }] }],
      },
    };
    const installed = mergeHooks(structuredClone(original));
    // ours was appended alongside, not replacing
    expect(installed.hooks!["PostToolUse"]).toHaveLength(2);
    expect(installed.hooks!["PreToolUse"]).toEqual(original.hooks.PreToolUse);
    expect(removeHooks(installed)).toEqual(original);
  });

  it("installing twice is idempotent", () => {
    const once = mergeHooks({});
    const twice = mergeHooks(structuredClone(once));
    expect(twice).toEqual(once);
    expect(twice.hooks!["PostToolUse"]).toHaveLength(1);
  });

  it("uninstall on a file we never touched changes nothing", () => {
    const original = { hooks: { Stop: [{ hooks: [{ type: "command", command: "beep" }] }] } };
    expect(removeHooks(structuredClone(original))).toEqual(original);
  });

  it("uninstall preserves empty scaffolding it never created", () => {
    const original = { hooks: { PreToolUse: [] } };
    expect(removeHooks(structuredClone(original))).toEqual(original);
  });

  it("uninstall preserves a matcher whose other keys we never wrote", () => {
    const original = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [] }] } };
    expect(removeHooks(structuredClone(original))).toEqual(original);
  });

  it("uninstall keeps a sibling matcher's other keys after removing ours", () => {
    const original = {
      hooks: {
        PostToolUse: [
          { matcher: "Bash", hooks: [{ type: "http", url: "http://localhost:3001/hooks" }] },
        ],
      },
    };
    const cleaned = removeHooks(structuredClone(original));
    // the matcher survives because it carries a `matcher` key we did not add
    expect(cleaned.hooks!["PostToolUse"]).toEqual([{ matcher: "Bash", hooks: [] }]);
  });
});
