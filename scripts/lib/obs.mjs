// Shared plumbing for the verifier scripts (observability.md §4): reading
// /metrics, diffing two scrapes, and loading the one budget file.
//
// It lives here because api-bench (report), stress (assert) and the obs-verify
// skill must agree on what a counter delta MEANS — three parsers would drift,
// and the first symptom would be two scripts disagreeing about whether a run
// breached a budget.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { histogramQuantile } from "core";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export async function loadBudgets() {
  const text = await readFile(join(ROOT, "perf", "budgets.json"), "utf8");
  const parsed = JSON.parse(text);
  delete parsed["$comment"];
  return parsed;
}

/** One sample line of the exposition format. */
export function parseMetrics(text) {
  const samples = [];
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    // The value pattern spells out scientific notation because the obvious
    // character class omits the exponent's minus sign: prom-client reports an
    // idle event loop as `5.11e-7`, and that line then matched nothing and was
    // dropped in silence — a sample that never arrives looks exactly like a
    // metric that isn't there.
    const NUMBER = "-?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?|NaN|[+-]?Inf";
    const match = new RegExp(`^([a-zA-Z_:][\\w:]*)(\\{(.*)\\})?\\s+(${NUMBER})$`).exec(line);
    if (match === null) continue;
    const labels = {};
    for (const pair of match[3]?.match(/(\w+)="((?:[^"\\]|\\.)*)"/g) ?? []) {
      const kv = /(\w+)="((?:[^"\\]|\\.)*)"/.exec(pair);
      labels[kv[1]] = kv[2].replace(/\\"/g, '"');
    }
    samples.push({ name: match[1], labels, value: Number(match[4]) });
  }
  return samples;
}

export async function scrape(api) {
  const res = await fetch(`${api}/metrics`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`GET ${api}/metrics answered ${res.status}`);
  return parseMetrics(await res.text());
}

/** Sum of every series of `name` whose labels match `match`. */
export function sum(samples, name, match = {}) {
  return samples
    .filter((s) => s.name === name)
    .filter((s) => Object.entries(match).every(([k, v]) => new RegExp(`^${v}$`).test(s.labels[k] ?? "")))
    .reduce((total, s) => total + s.value, 0);
}

/** The single value of an unlabelled gauge, or null when it has no sample —
 *  "no data" and "zero" are different answers and must not be conflated. */
export function gauge(samples, name) {
  const found = samples.filter((s) => s.name === name);
  return found.length === 0 ? null : found[0].value;
}

export const delta = (before, after, name, match = {}) =>
  sum(after, name, match) - sum(before, name, match);

/**
 * The p-quantile of what a histogram observed BETWEEN two scrapes — bucket
 * counts are cumulative-since-boot, so the run's own latency only appears
 * after subtracting the baseline. The estimate itself is core's
 * `histogramQuantile` (Prometheus's own arithmetic, unit-tested there);
 * everything here is the diff.
 * @returns seconds, or null when nothing was observed in the window.
 */
export function windowQuantile(before, after, name, q, match = {}) {
  const matches = (sample) =>
    Object.entries(match).every(([k, v]) => new RegExp(`^${v}$`).test(sample.labels[k] ?? ""));

  const counts = new Map();
  for (const sample of after.filter((s) => s.name === `${name}_bucket`)) {
    if (!matches(sample)) continue;
    counts.set(sample.labels.le, (counts.get(sample.labels.le) ?? 0) + sample.value);
  }
  for (const sample of before.filter((s) => s.name === `${name}_bucket`)) {
    if (!matches(sample) || !counts.has(sample.labels.le)) continue;
    counts.set(sample.labels.le, counts.get(sample.labels.le) - sample.value);
  }

  // `Number("+Inf")` is NaN, not Infinity — the overflow bucket then sorts
  // wherever a NaN comparison leaves it. It works out only because
  // prom-client emits +Inf last; fed the same buckets in another order, a p95
  // over a histogram with 10% of observations past the top finite bound
  // returned 0 instead of that bound. Understating latency is the direction
  // that turns a breached budget green, so the parse is explicit.
  const buckets = [...counts].map(([le, count]) => ({
    le: le === "+Inf" ? Infinity : Number(le),
    count,
  }));
  return histogramQuantile(buckets, q);
}

export async function writeArtifact(kind, label, name, body) {
  const dir = join(ROOT, kind, label);
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await writeFile(path, `${JSON.stringify(body, null, 2)}\n`);
  return path;
}

/** `--flag value` pairs, the convention the other scripts already use. */
export function parseArgs(argv = process.argv) {
  const args = new Map();
  for (let i = 2; i < argv.length; i += 1) {
    if (!argv[i].startsWith("--")) continue;
    const key = argv[i].replace(/^--/, "");
    const next = argv[i + 1];
    // A valueless flag ("--keep") is a boolean. Pairing blindly made it
    // swallow the flag after it, so `--keep --verbose` set keep="--verbose"
    // and dropped verbose entirely.
    if (next === undefined || next.startsWith("--")) args.set(key, "true");
    else {
      args.set(key, next);
      i += 1;
    }
  }
  return args;
}
