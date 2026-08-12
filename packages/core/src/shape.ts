// Session-shape classifier (01-domain.md §Session shapes). Rules are checked
// in this exact order; first match wins. Returns the evidence strings that
// fired, verbatim — the Session page displays them.
import type { AssembledSession, ShapeResult } from "./types.ts";
import { toolCategory } from "./types.ts";

const DELEGATE_NAMES = new Set(["Agent", "Task", "Workflow"]);
const TWO_MINUTES_MS = 2 * 60 * 1000;

export function classifySession(s: AssembledSession): ShapeResult {
  const calls = s.turns.flatMap((t) => t.toolCalls);
  const callCount = calls.length;
  const errorCount = calls.filter((c) => c.isError).length;

  // 1. delegation: any tool call named Agent, Task, or Workflow
  const delegateCalls = calls.filter((c) => DELEGATE_NAMES.has(c.name));
  if (delegateCalls.length > 0) {
    const byName = new Map<string, number>();
    for (const c of delegateCalls) byName.set(c.name, (byName.get(c.name) ?? 0) + 1);
    const parts = [...byName].map(([name, n]) => `${n} call${n === 1 ? "" : "s"} to ${name}`);
    return { shape: "delegation", evidence: [`delegation: ${parts.join(", ")}`] };
  }

  // 2. one-shot: exactly 1 turn AND ≥1 tool call AND zero tool errors
  if (s.turns.length === 1 && callCount >= 1 && errorCount === 0) {
    return {
      shape: "one-shot",
      evidence: [`one-shot: 1 turn, ${callCount} tool calls, 0 errors`],
    };
  }

  // 3. thrash: ≥3 Edit/Write to the same file within one turn, OR
  //    tool error rate ≥ 25% (min 4 calls)
  for (const turn of s.turns) {
    const editsByFile = new Map<string, number>();
    for (const c of turn.toolCalls) {
      // no file_path in the tool_use input → this clause cannot fire (no guessing)
      if ((c.name === "Edit" || c.name === "Write") && c.filePath !== null) {
        const n = (editsByFile.get(c.filePath) ?? 0) + 1;
        editsByFile.set(c.filePath, n);
        if (n >= 3) {
          return {
            shape: "thrash",
            evidence: [`thrash: ${n} Edit/Write calls to ${c.filePath} in turn ${turn.idx}`],
          };
        }
      }
    }
  }
  if (callCount >= 4 && errorCount / callCount >= 0.25) {
    return {
      shape: "thrash",
      evidence: [
        `thrash: ${((errorCount / callCount) * 100).toFixed(0)}% tool error rate (${errorCount}/${callCount})`,
      ],
    };
  }

  // 4. correction-loop: ≥3 turns AND ≥50% of follow-up prompts < 2 min
  //    after the previous assistant stop
  if (s.turns.length >= 3) {
    let fast = 0;
    let gaps = 0;
    for (let i = 1; i < s.turns.length; i++) {
      const prevEnd = s.turns[i - 1]!.endedAt;
      if (prevEnd === null) continue;
      gaps++;
      if (s.turns[i]!.startedAt - prevEnd < TWO_MINUTES_MS) fast++;
    }
    if (gaps > 0 && fast / gaps >= 0.5) {
      return {
        shape: "correction-loop",
        evidence: [`correction-loop: ${fast}/${gaps} follow-up prompts arrived < 2 min after the previous stop`],
      };
    }
  }

  // 5. explore-heavy: ≥60% of tool calls are read-category (min 5 calls)
  if (callCount >= 5) {
    const readCount = calls.filter((c) => toolCategory(c.name) === "read").length;
    if (readCount / callCount >= 0.6) {
      return {
        shape: "explore-heavy",
        evidence: [
          `explore-heavy: ${((readCount / callCount) * 100).toFixed(0)}% of ${callCount} tool calls are Read/Grep/Glob/WebFetch/WebSearch/ToolSearch`,
        ],
      };
    }
  }

  // 6. hand-holding: ≥6 turns AND < 2 tool calls per turn
  if (s.turns.length >= 6 && callCount / s.turns.length < 2) {
    return {
      shape: "hand-holding",
      evidence: [
        `hand-holding: ${s.turns.length} turns, ${(callCount / s.turns.length).toFixed(1)} tool calls per turn`,
      ],
    };
  }

  return { shape: "other", evidence: ["other: no rule fired"] };
}
