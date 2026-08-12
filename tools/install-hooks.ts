// Manages the Claude Code hook entries in a settings file.
//
//   --print      (default) show the JSON to merge
//   --write      merge into the settings file, after a timestamped backup
//   --uninstall  remove exactly our two entries
//   --file PATH  target an alternate settings file (what tests use)
//
// It must never touch any key it did not add: read-modify-write, and on
// uninstall it removes only entries whose url is ours, leaving any other
// hooks — and any empty scaffolding it did not create — alone.
//
// LIVE `--write` IS A MAINTAINER ACTION, NEVER AN AGENT ONE: an agent
// building this product IS a Claude Code session governed by that file, so
// installing an HTTP hook mid-build makes every later tool call POST to an
// API that may be down.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HOOK_URL = process.env["HOOK_URL"] ?? "http://localhost:3001/hooks";
const HOOK_EVENTS = ["PostToolUse", "Stop"] as const;

interface HookEntry {
  type?: string;
  url?: string;
  timeout?: number;
  [key: string]: unknown;
}
interface HookMatcher {
  hooks?: HookEntry[];
  [key: string]: unknown;
}
type Settings = Record<string, unknown> & { hooks?: Record<string, HookMatcher[]> };

export const ourEntry = (): HookEntry => ({ type: "http", url: HOOK_URL, timeout: 5 });

export function hookConfig(): Record<string, HookMatcher[]> {
  const hooks: Record<string, HookMatcher[]> = {};
  for (const event of HOOK_EVENTS) hooks[event] = [{ hooks: [ourEntry()] }];
  return hooks;
}

const isOurs = (entry: HookEntry): boolean => entry.type === "http" && entry.url === HOOK_URL;

export function mergeHooks(settings: Settings): Settings {
  const next: Settings = { ...settings, hooks: { ...(settings.hooks ?? {}) } };
  for (const event of HOOK_EVENTS) {
    const matchers = [...(next.hooks![event] ?? [])];
    const already = matchers.some((m) => (m.hooks ?? []).some(isOurs));
    if (!already) matchers.push({ hooks: [ourEntry()] });
    next.hooks![event] = matchers;
  }
  return next;
}

export function removeHooks(settings: Settings): Settings {
  if (settings.hooks === undefined) return { ...settings };
  const hooks: Record<string, HookMatcher[]> = {};
  for (const [event, matchers] of Object.entries(settings.hooks)) {
    const kept = matchers.filter((m) => {
      if (m.hooks === undefined) return true; // not ours to judge
      const inner = m.hooks.filter((h) => !isOurs(h));
      if (inner.length === m.hooks.length) return true; // untouched
      m.hooks = inner;
      // drop the matcher only if WE emptied it AND it carries nothing else;
      // pre-existing empty scaffolding we never added must survive intact
      return inner.length > 0 || Object.keys(m).length > 1;
    });
    // an event key we emptied disappears; one that was already empty stays
    if (kept.length > 0 || matchers.length === 0) hooks[event] = kept;
  }
  const next: Settings = { ...settings };
  if (Object.keys(hooks).length > 0) next.hooks = hooks;
  // nothing left: drop the key only if OUR entries are what emptied it —
  // an already-empty `hooks: {}` we never wrote stays exactly as we found it
  else if (Object.keys(settings.hooks).length > 0) delete next.hooks;
  else next.hooks = {};
  return next;
}

function readSettings(path: string): Settings {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8").trim();
  if (text === "") return {};
  return JSON.parse(text) as Settings;
}

function writeSettings(path: string, settings: Settings): void {
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
}

function main(argv: string[]): void {
  const fileIndex = argv.indexOf("--file");
  const path =
    fileIndex === -1 ? join(homedir(), ".claude", "settings.json") : (argv[fileIndex + 1] ?? "");
  if (path === "") {
    console.error("--file needs a path");
    process.exit(1);
  }
  const write = argv.includes("--write");
  const uninstall = argv.includes("--uninstall");

  if (!write && !uninstall) {
    console.log("Merge this into your Claude Code settings (hooks key):\n");
    console.log(JSON.stringify({ hooks: hookConfig() }, null, 2));
    console.log(`\nTarget file: ${path}`);
    console.log("Apply with: node --experimental-strip-types tools/install-hooks.ts --write");
    return;
  }

  const before = readSettings(path);
  if (existsSync(path)) {
    const backup = `${path}.bak-${new Date().toISOString().replaceAll(":", "-")}`;
    copyFileSync(path, backup);
    console.log(`backed up → ${backup}`);
  }
  const after = uninstall ? removeHooks(before) : mergeHooks(before);
  writeSettings(path, after);
  console.log(`${uninstall ? "removed" : "installed"} saasparilla hooks in ${path}`);
}

if (process.argv[1]?.endsWith("install-hooks.ts") === true) main(process.argv.slice(2));
