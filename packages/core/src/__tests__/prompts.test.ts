// The prompt templates. Two things are worth testing about a prompt and the
// rest is not: that the SCHEMA it enforces is built from the live catalog
// (so a metric the server does not publish is unrepresentable), and that the
// facts it states are the facts it was given (so the model is never asked to
// do arithmetic we already did).
import { describe, expect, it } from "vitest";
import {
  ANSWER_PROMPT_VERSION,
  ASK_PROMPT_VERSION,
  DIGEST_PROMPT_VERSION,
  askAnswerPrompt,
  askQueryPrompt,
  askSchema,
  digestPrompt,
  type AskQueryDraft,
  type DigestInput,
  type PromptMetric,
} from "../prompts.ts";

const CATALOG: PromptMetric[] = [
  {
    id: "sessions.count",
    name: "Sessions",
    unit: "count",
    description: "Conversations started.",
    groupBys: ["project", "model"],
  },
  {
    id: "tools.calls",
    name: "Tool calls",
    unit: "count",
    description: "Invocations.",
    groupBys: ["project", "tool"],
  },
];

const INPUT: DigestInput = {
  weekStart: "2026-08-03",
  weekEnd: "2026-08-09",
  timezone: "America/New_York",
  totals: { sessions: 40, tokens: 1_234_567, costUsd: 12.5, focusSeconds: 7200 },
  projects: [
    {
      project: "saasparilla",
      sessions: 30,
      tokens: 1_000_000,
      costUsd: 10,
      focusSeconds: 5400,
      shapes: { "explore-heavy": 12, "one-shot": 3 },
      previous: { sessions: 20, tokens: 800_000, costUsd: 8 },
    },
  ],
};

describe("askSchema", () => {
  it("builds the metric enum FROM the catalog, so an unpublished metric is unrepresentable", () => {
    const schema = askSchema(CATALOG) as {
      properties: { metrics: { items: { enum: string[] } }; groupBy: { enum: (string | null)[] } };
    };
    expect(schema.properties.metrics.items.enum).toEqual(["sessions.count", "tools.calls"]);
    // groupBy is the UNION across metrics, deduped and sorted, plus null.
    expect(schema.properties.groupBy.enum).toEqual(["model", "project", "tool", null]);
  });

  it("bounds what the model may ask for", () => {
    const schema = askSchema(CATALOG) as {
      additionalProperties: boolean;
      properties: { metrics: { maxItems: number }; filters: { maxItems: number } };
    };
    // A model that requests every metric turns one question into a table scan.
    expect(schema.properties.metrics.maxItems).toBe(4);
    expect(schema.properties.filters.maxItems).toBe(3);
    // No extra keys: `limit`/`cursor`/`fresh` are ours, never the model's.
    expect(schema.additionalProperties).toBe(false);
  });

  it("names no metric of its own", () => {
    // A hardcoded id here would be a second catalog to keep in sync — the M7
    // lesson, one layer up.
    const empty = askSchema([]) as { properties: { metrics: { items: { enum: string[] } } } };
    expect(empty.properties.metrics.items.enum).toEqual([]);
  });
});

describe("askQueryPrompt", () => {
  it("lists every catalog metric with its unit and groupBys", () => {
    const prompt = askQueryPrompt("how many sessions?", CATALOG, "2026-08-13");
    for (const metric of CATALOG) expect(prompt).toContain(metric.id);
    expect(prompt).toContain("[groupBy: project, tool]");
    // The model cannot know the date; leaving it out is how "last 30 days"
    // silently becomes the model's training cutoff.
    expect(prompt).toContain("Today is 2026-08-13");
  });
});

describe("digestPrompt", () => {
  it("states the deltas rather than asking the model to compute them", () => {
    const prompt = digestPrompt(INPUT);
    // 1,000,000 vs 800,000 = +25%. Given, not derived: a model that miscounts
    // a percentage discredits the whole digest.
    expect(prompt).toContain("+25% vs prior week");
  });

  it("says a missing cost is unknown instead of printing zero", () => {
    const prompt = digestPrompt({
      ...INPUT,
      totals: { ...INPUT.totals, costUsd: null },
      projects: [{ ...INPUT.projects[0]!, costUsd: null, previous: null }],
    });
    expect(prompt).toContain("estimated cost: unknown");
    expect(prompt).not.toContain("$0.00");
    // No prior week is stated as such, never as a 0% change.
    expect(prompt).toContain("no prior week");
  });

  it("handles an empty week without pretending it had activity", () => {
    const prompt = digestPrompt({ ...INPUT, projects: [] });
    expect(prompt).toContain("(no project activity this week)");
  });

  it("asks for exactly 5 bullets and nothing around them", () => {
    const prompt = digestPrompt(INPUT);
    expect(prompt).toContain("exactly 5 bullets");
    expect(prompt).toContain("no heading");
  });

  it("warns that focus time does not sum across projects", () => {
    // A real dry run showed 67.4h total against 71.4h of parts — correct
    // (overlapping activity merges) but it reads as a contradiction, and a
    // model asked to report what changed will report the arithmetic instead.
    // Collapsed, because the note wraps across lines in the rendered prompt.
    const flat = digestPrompt(INPUT).replace(/\s+/g, " ");
    expect(flat).toContain("focus time merges overlapping activity");
    // @3's wording, not @2's: "do not report it as a discrepancy" made the
    // model spend a bullet saying it was not one.
    expect(flat).toContain("not worth a bullet — do not mention it");
  });
});

/** The answer prompt's inputs, shared by the phrase test and the hash below so
 *  the two cannot drift apart and pin different renderings. */
const ANSWER_ARGS: [string, AskQueryDraft, string] = [
  "how many?",
  {
    metrics: ["sessions.count"],
    groupBy: null,
    timeDimension: { granularity: "day", start: "a", end: "b" },
    filters: [],
  },
  '[{"ts":"2026-08-01","sessions.count":3}]',
];

describe("askAnswerPrompt", () => {
  it("carries the rows and forbids inventing what is not in them", () => {
    const prompt = askAnswerPrompt(...ANSWER_ARGS);
    expect(prompt).toContain('"sessions.count":3');
    expect(prompt).toContain("say exactly what is missing");
  });
});

describe("prompt versions", () => {
  it("are stated, so every audit row attributes an answer to a wording", () => {
    // These are the values written to llm_calls.prompt_version. Changing a
    // template without bumping one makes every historical row a lie.
    expect(DIGEST_PROMPT_VERSION).toBe("digest@4");
    expect(ASK_PROMPT_VERSION).toBe("ask@1");
    // The third one. It was missing here, and missing from the hash below, for
    // the whole of M8: askAnswerPrompt writes the sentences the USER reads, and
    // its version reaches llm_calls.prompt_version on every /ask — the one
    // prompt where a silent edit is visible to a human and invisible to us.
    expect(ANSWER_PROMPT_VERSION).toBe("answer@1");
  });

  it("pin the RENDERED TEXT, not just the number beside it", () => {
    // The assertion above cannot do what the file header claims. It pins the
    // version, so it fires when somebody bumps — and stays green when somebody
    // edits a sentence and does not. Every phrase-level `toContain` above has
    // the same hole: it covers the phrases it names and nothing else.
    //
    // A hash closes it. Edit any character of the rendered prompt and this
    // fails; the fix is to bump the version and update the digest here, in one
    // diff, which is exactly the discipline `llm_calls.prompt_version` depends
    // on. Nothing else in the repo asserts what was actually sent to a model.
    // FNV-1a, hand-written: core carries no @types/node, and this needs only
    // to change when the text does — not to resist an adversary.
    const sha = (text: string): string => {
      let hash = 0x811c9dc5;
      for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
      }
      return hash.toString(16).padStart(8, "0");
    };
    expect(`${DIGEST_PROMPT_VERSION} ${sha(digestPrompt(INPUT))}`).toBe(
      "digest@4 c1352770",
    );
    expect(`${ASK_PROMPT_VERSION} ${sha(askQueryPrompt("how many sessions?", CATALOG, "2026-08-13"))}`).toBe(
      "ask@1 cb39eb2e",
    );
    expect(`${ANSWER_PROMPT_VERSION} ${sha(askAnswerPrompt(...ANSWER_ARGS))}`).toBe(
      "answer@1 5a06d203",
    );
  });
});

describe("the digest prompt names its calendar", () => {
  it("states the timezone the week belongs to, not a hardcoded UTC", () => {
    // @4. The prompt used to say "(UTC)" over numbers bucketed in whatever zone
    // the server ran in — true only by accident. A model told the wrong
    // calendar has no way to notice, and the digest reads just as plausibly.
    expect(digestPrompt(INPUT)).toContain("2026-08-03 to 2026-08-09 (America/New_York)")
    expect(digestPrompt({ ...INPUT, timezone: "UTC" })).toContain("(UTC)")
    expect(digestPrompt(INPUT)).not.toContain("(UTC)")
  })
})
