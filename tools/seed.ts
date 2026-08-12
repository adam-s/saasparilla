// Deterministic synthetic transcripts (02-data-plane.md §Synthetic fixtures).
// Seeded mulberry32, constant time origin, no Date.now() — same input, same
// bytes, so `diff -r` is clean across runs and goldens stay reviewable.
// Real transcripts NEVER enter git; these fixtures are the only committed data.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SEED = 0xc0ffee;
const ORIGIN = Date.parse("2026-05-01T00:00:00Z");
const DAYS = 90;
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "projects");

const PROJECTS = ["alpha", "beta", "gamma"].map((name) => ({
  name,
  dir: `-Users-demo-Projects-${name}`,
}));

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(SEED);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const between = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
const iso = (ms: number): string => new Date(ms).toISOString();

/** Deterministic UUIDv4-shaped id from the PRNG (no crypto, no clock). */
function uuid(): string {
  const hex: string[] = [];
  for (let i = 0; i < 32; i++) hex.push(Math.floor(rand() * 16).toString(16));
  hex[12] = "4";
  hex[16] = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  const s = hex.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

const MODELS = ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5", "claude-opus-4-8"];
const READ_TOOLS = ["Read", "Grep", "Glob", "WebSearch"];
const WRITE_TOOLS = ["Edit", "Write"];
const BRANCHES = ["main", "feat/ingest", "fix/flaky-test"];

type Shape =
  | "one-shot"
  | "delegation"
  | "explore-heavy"
  | "correction-loop"
  | "thrash"
  | "hand-holding"
  | "other";

interface Plan {
  shape: Shape;
  turns: number;
  /** tool names per turn */
  toolsFor: (turnIdx: number) => string[];
  errorRate: number;
  fastFollowUps: boolean;
  sameFile: boolean;
}

function planFor(shape: Shape): Plan {
  switch (shape) {
    case "one-shot":
      return {
        shape,
        turns: 1,
        toolsFor: () => [pick(READ_TOOLS), pick(WRITE_TOOLS)],
        errorRate: 0,
        fastFollowUps: false,
        sameFile: false,
      };
    case "delegation":
      return {
        shape,
        turns: between(2, 4),
        toolsFor: (i) => (i === 0 ? ["Agent", "Agent"] : [pick(READ_TOOLS)]),
        errorRate: 0.05,
        fastFollowUps: false,
        sameFile: false,
      };
    case "explore-heavy":
      return {
        shape,
        turns: between(2, 3),
        toolsFor: () => [pick(READ_TOOLS), pick(READ_TOOLS), pick(READ_TOOLS)],
        errorRate: 0,
        fastFollowUps: false,
        sameFile: false,
      };
    case "correction-loop":
      return {
        shape,
        turns: between(3, 6),
        toolsFor: () => [pick(WRITE_TOOLS)],
        errorRate: 0.05,
        fastFollowUps: true,
        sameFile: false,
      };
    case "thrash":
      return {
        shape,
        turns: between(2, 4),
        toolsFor: () => ["Edit", "Edit", "Edit"],
        errorRate: 0.1,
        fastFollowUps: false,
        sameFile: true,
      };
    case "hand-holding":
      return {
        shape,
        turns: between(6, 9),
        toolsFor: (i) => (i % 3 === 0 ? ["Bash"] : []),
        errorRate: 0,
        fastFollowUps: false,
        sameFile: false,
      };
    case "other":
      // 2 turns × 2 Bash calls, no errors: too many turns for one-shot, too
      // few for correction-loop/hand-holding, no edits or errors for thrash,
      // no reads for explore-heavy — the only session that reaches `other`.
      return {
        shape,
        turns: 2,
        toolsFor: () => ["Bash", "Bash"],
        errorRate: 0,
        fastFollowUps: false,
        sameFile: false,
      };
  }
}

interface Variant {
  sidechain: boolean;
  interrupted: boolean;
  malformed: boolean;
  unknownRecord: boolean;
  unknownModel: boolean;
}

function buildSession(startMs: number, shape: Shape, variant: Variant): string {
  const plan = planFor(shape);
  const sessionId = uuid();
  const model = variant.unknownModel ? "some-future-model-9" : pick(MODELS);
  const branch = pick(BRANCHES);
  const lines: string[] = [];
  let t = startMs;
  const push = (o: object): void => {
    lines.push(JSON.stringify(o));
  };

  push({
    type: "ai-title",
    timestamp: iso(t),
    sessionId,
    aiTitle: `${shape} session in ${uuid().slice(0, 4)}`,
  });

  for (let turn = 0; turn < plan.turns; turn++) {
    if (turn > 0) t += plan.fastFollowUps ? between(20_000, 100_000) : between(200_000, 900_000);
    push({
      type: "user",
      uuid: uuid(),
      timestamp: iso(t),
      sessionId,
      cwd: "/Users/demo/Projects",
      gitBranch: branch,
      version: "2.1.0",
      message: { role: "user", content: [{ type: "text", text: "x".repeat(between(80, 2400)) }] },
    });

    const tools = plan.toolsFor(turn);
    const requestId = `req_${uuid().slice(0, 8)}`;
    t += between(2_000, 9_000);
    push({
      type: "assistant",
      uuid: uuid(),
      requestId,
      timestamp: iso(t),
      sessionId,
      message: {
        model,
        usage: {
          input_tokens: between(400, 4_000),
          output_tokens: between(100, 1_800),
          cache_read_input_tokens: between(1_000, 90_000),
          cache_creation_input_tokens: between(0, 8_000),
          service_tier: "standard",
        },
        content: tools.map((name) => ({
          type: "tool_use",
          id: `toolu_${uuid().replaceAll("-", "").slice(0, 20)}`,
          name,
          input:
            name === "Edit" || name === "Write"
              ? { file_path: plan.sameFile ? "/Users/demo/Projects/app.ts" : `/f/${uuid().slice(0, 6)}.ts` }
              : { pattern: "x" },
        })),
      },
    });

    const emitted = JSON.parse(lines[lines.length - 1]!) as {
      message: { content: { id: string }[] };
    };
    const lastTool = emitted.message.content.length - 1;
    emitted.message.content.forEach((block, i) => {
      // an interrupted session leaves its final tool_use unmatched
      if (variant.interrupted && turn === plan.turns - 1 && i === lastTool) return;
      t += between(300, 12_000);
      push({
        type: "user",
        timestamp: iso(t),
        sessionId,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: block.id,
              content: "ok",
              ...(rand() < plan.errorRate ? { is_error: true } : {}),
            },
          ],
        },
        toolUseResult: { durationMs: between(120, 30_000) },
      });
    });

    if (variant.sidechain && turn === 0) {
      t += between(1_000, 5_000);
      push({
        type: "assistant",
        uuid: uuid(),
        requestId: `req_${uuid().slice(0, 8)}`,
        timestamp: iso(t),
        sessionId,
        isSidechain: true,
        message: {
          model,
          usage: { input_tokens: between(200, 2_000), output_tokens: between(50, 500) },
          content: [
            { type: "tool_use", id: `toolu_sc_${uuid().slice(0, 8)}`, name: pick(READ_TOOLS), input: {} },
          ],
        },
      });
    }
  }

  if (variant.unknownRecord)
    lines.push(JSON.stringify({ type: "future-record-kind", timestamp: iso(t), sessionId }));
  if (variant.malformed) lines.push('{"type":"user","broken":');

  return `${lines.join("\n")}\n`;
}

// Every shape at least 8 times, spread across projects and 90 days.
const SHAPES: Shape[] = [
  "one-shot",
  "delegation",
  "explore-heavy",
  "correction-loop",
  "thrash",
  "hand-holding",
  "other",
];

function main(): void {
  rmSync(OUT, { recursive: true, force: true });
  const counts = new Map<string, number>();
  let total = 0;

  for (const project of PROJECTS) mkdirSync(join(OUT, project.dir), { recursive: true });

  // 32 rounds × 7 shapes ≈ 224 sessions, ≥8 of each shape by construction
  for (let round = 0; round < 32; round++) {
    for (const shape of SHAPES) {
      const project = PROJECTS[total % PROJECTS.length]!;
      const day = (total * 7) % DAYS;
      const startMs = ORIGIN + day * 86_400_000 + between(8, 20) * 3_600_000 + between(0, 59) * 60_000;
      const variant: Variant = {
        sidechain: total % 5 === 0,
        interrupted: total % 17 === 0,
        malformed: total % 23 === 0,
        unknownRecord: total % 13 === 0,
        unknownModel: total % 29 === 0,
      };
      const body = buildSession(startMs, shape, variant);
      const sessionId = (JSON.parse(body.split("\n")[0]!) as { sessionId: string }).sessionId;
      writeFileSync(join(OUT, project.dir, `${sessionId}.jsonl`), body);
      counts.set(shape, (counts.get(shape) ?? 0) + 1);
      total++;
    }
  }

  console.log(`seed: ${total} sessions across ${PROJECTS.length} projects → ${OUT}`);
  for (const [shape, n] of [...counts].sort()) console.log(`  ${shape}: ${n}`);
}

main();
