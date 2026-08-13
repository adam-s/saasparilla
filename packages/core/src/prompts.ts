// Versioned prompt templates (IMPLEMENTATION §T12.0).
//
// They live in `core`, not in the API, for one reason: a prompt is a contract
// with a model, and every model call is audited against the VERSION that
// produced it (`llm_calls.prompt_version`). Keeping the text next to the
// domain types it describes means a metric rename and the prompt that names
// that metric change in the same package, and the version bump is visible in
// the same diff.
//
// **Bump the version whenever the rendered text changes.** The audit table's
// whole value is "which wording produced this answer", and a silent edit
// makes every historical row a lie about what was sent.
//
// Pure string building, zero dependencies — same rule as the rest of core.

/** A metric as the catalog publishes it. Passed IN rather than imported: core
 *  must not depend on the API, and a prompt that hardcoded metric ids would be
 *  a second catalog to keep in sync (the M7 lesson, one layer up). */
export interface PromptMetric {
  id: string;
  name: string;
  unit: string;
  description: string;
  groupBys: readonly string[];
}

// ---------------------------------------------------------------- digest

/** One project's week, plus the same numbers a week earlier. Deltas are given
 *  to the model rather than computed by it — arithmetic is not what it is for,
 *  and a model that miscounts a percentage discredits the whole digest. */
export interface DigestProject {
  project: string;
  sessions: number;
  tokens: number;
  costUsd: number | null;
  focusSeconds: number;
  /** Session shapes for the week, e.g. `{ "explore-heavy": 12 }`. */
  shapes: Record<string, number>;
  previous: { sessions: number; tokens: number; costUsd: number | null } | null;
}

export interface DigestInput {
  /** Monday, YYYY-MM-DD, in `timezone`. */
  weekStart: string;
  weekEnd: string;
  /** The calendar these seven days belong to — the server's analytics zone.
   *  Stated to the model rather than assumed: the prompt used to say "(UTC)"
   *  over numbers that were bucketed somewhere else entirely. */
  timezone: string;
  totals: { sessions: number; tokens: number; costUsd: number | null; focusSeconds: number };
  /** Busiest first; the caller decides how many make the cut. */
  projects: DigestProject[];
}

// @2 added the focus-time note; @3 reworded it after a live run showed the
// model spending a bullet on it; @4 names the timezone the week belongs to
// instead of hardcoding "(UTC)", which was false whenever the server bucketed
// anywhere else. Bumped each time because the rendered text changed, which is
// the rule: `llm_calls.prompt_version` is only worth recording if it actually
// identifies the wording that produced an answer.
export const DIGEST_PROMPT_VERSION = "digest@4";

const usd = (value: number | null): string => (value === null ? "unknown" : `$${value.toFixed(2)}`);
const hours = (seconds: number): string => `${(seconds / 3600).toFixed(1)}h`;

const delta = (now: number, before: number | undefined): string => {
  if (before === undefined || before === 0) return "no prior week";
  const change = ((now - before) / before) * 100;
  return `${change >= 0 ? "+" : ""}${change.toFixed(0)}% vs prior week`;
};

/** The weekly digest prompt. Deliberately hands the model FACTS and asks for
 *  reading, not retrieval: it never sees a transcript, a file path, or a
 *  prompt body — only the aggregates below, which is the privacy boundary
 *  stated as an input contract rather than promised in prose. */
export function digestPrompt(input: DigestInput): string {
  const lines: string[] = [];
  lines.push(
    "You are writing a short weekly engineering report about one developer's own",
    "Claude Code usage. You are given aggregate numbers only — no code, no prompts,",
    "no file contents. Base every statement on the numbers below and never invent",
    "a cause you cannot see in them.",
    "",
    `Week: ${input.weekStart} to ${input.weekEnd} (${input.timezone}).`,
    "",
    "TOTALS",
    `- sessions: ${input.totals.sessions}`,
    `- tokens: ${input.totals.tokens.toLocaleString("en-US")}`,
    `- estimated cost: ${usd(input.totals.costUsd)}`,
    `- focus time: ${hours(input.totals.focusSeconds)}`,
    "",
    "BY PROJECT (busiest first)",
  );

  if (input.projects.length === 0) lines.push("- (no project activity this week)");
  for (const project of input.projects) {
    const shapes =
      Object.entries(project.shapes)
        .sort((a, b) => b[1] - a[1])
        .map(([shape, count]) => `${shape} ${count}`)
        .join(", ") || "none recorded";
    lines.push(
      `- ${project.project}: ${project.sessions} sessions, ` +
        `${project.tokens.toLocaleString("en-US")} tokens (${delta(project.tokens, project.previous?.tokens)}), ` +
        `${usd(project.costUsd)}, ${hours(project.focusSeconds)} focus; shapes: ${shapes}`,
    );
  }

  lines.push(
    "",
    // Without this, the totals look self-contradictory: focus time merges
    // overlapping tool activity, so the total is LESS than the projects added
    // up (a real run showed 67.4h total against 71.4h of parts).
    //
    // @2 said "do not report it as a discrepancy" and the model spent a whole
    // bullet explaining that it was not one — measured on a live run. Saying
    // "do not mention it" is the version that actually buys back the bullet.
    "Note: focus time merges overlapping activity, so the total is not the sum",
    "of the projects. That is expected and is not worth a bullet — do not",
    "mention it.",
    "",
    "Write exactly 5 bullets, one line each, in the register of an engineering",
    "status report: specific, quantified, no praise and no filler. Lead with what",
    "changed. If a number is unknown, say so rather than estimating. Output only",
    "the bullets as Markdown `- ` lines, with no heading and no closing summary.",
  );
  return lines.join("\n");
}

// ---------------------------------------------------------------- ask

// Still @1 although T12.2 edited the text and the schema. The bump rule exists
// so no stored row misdescribes the wording that produced it, and T12.0 shipped
// this prompt without ever calling a model with it: `select ... from llm_calls`
// carried zero ask rows when the edit was made. Nothing to protect, so no
// version history is manufactured. Every edit from here bumps.
export const ASK_PROMPT_VERSION = "ask@1";

/** Fields the MODEL chooses. `limit`, `cursor` and `fresh` are ours: letting a
 *  model set the page size is how one question costs a full table scan. */
export interface AskQueryDraft {
  metrics: string[];
  groupBy: string | null;
  timeDimension: { granularity: string | null; start: string; end: string };
  filters: { field: string; op: string; value: string }[];
}

const FILTER_FIELDS = [
  "project.id",
  "project.path",
  "session.model",
  "session.shape",
  "session.git_branch",
  "session.started_at",
  "tool.name",
] as const;
/** No `IN`. The server's validator requires an ARRAY value for it while this
 *  schema's `value` is a string, so a model obeying the schema would emit a
 *  filter the server then rejects — two descriptions of one contract that
 *  disagree. EQ says the same thing for a single value, and dropping the op is
 *  cheaper than widening `value` to a union every provider must handle. */
const FILTER_OPS = ["EQ", "GTE", "LTE", "DESCENDANT_OF"] as const;
const GRANULARITIES = ["hour", "day", "week", "month"] as const;

/** The JSON Schema the provider enforces. On the claude-cli path this is
 *  `--json-schema`, which the CLI implements as forced tool-use (measured:
 *  `stop_reason` comes back `tool_use`) — so this IS the "forced tool-use
 *  against the metric catalog" the spec asks for, using the transport's own
 *  mechanism rather than a hand-rolled tool loop.
 *
 *  The metric and groupBy enums are built FROM the catalog, so a metric the
 *  server does not publish is unrepresentable rather than merely discouraged. */
export function askSchema(catalog: readonly PromptMetric[]): Record<string, unknown> {
  const groupBys = [...new Set(catalog.flatMap((metric) => metric.groupBys))].sort();
  return {
    type: "object",
    additionalProperties: false,
    required: ["metrics", "timeDimension", "groupBy", "filters"],
    properties: {
      metrics: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        items: { type: "string", enum: catalog.map((metric) => metric.id) },
      },
      groupBy: { type: ["string", "null"], enum: [...groupBys, null] },
      timeDimension: {
        type: "object",
        additionalProperties: false,
        required: ["granularity", "start", "end"],
        properties: {
          // null is a REAL answer here, not an omission: it collapses the
          // window to one row per group, which is what a ranking question
          // ("which project cost the most") wants. Without it the model must
          // pick a bucket and the ranking arrives as 30 rows per project.
          granularity: { type: ["string", "null"], enum: [...GRANULARITIES, null] },
          start: { type: "string", description: "inclusive YYYY-MM-DD" },
          end: { type: "string", description: "inclusive YYYY-MM-DD" },
        },
      },
      filters: {
        type: "array",
        maxItems: 3,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["field", "op", "value"],
          properties: {
            field: { type: "string", enum: [...FILTER_FIELDS] },
            op: { type: "string", enum: [...FILTER_OPS] },
            value: { type: "string" },
          },
        },
      },
    },
  };
}

/** Translate a question into a /query body. The model never sees data and never
 *  writes the answer here — it writes the QUERY, we execute it, and a second
 *  step words the result. That split is what makes the answer checkable: the
 *  UI shows the query beside the answer, so a wrong reading is visible. */
export function askQueryPrompt(
  question: string,
  catalog: readonly PromptMetric[],
  today: string,
): string {
  const rows = catalog.map(
    (metric) =>
      `- ${metric.id} (${metric.unit}) — ${metric.name}: ${metric.description}` +
      (metric.groupBys.length > 0 ? ` [groupBy: ${metric.groupBys.join(", ")}]` : ""),
  );
  return [
    "Translate the question into a query against this metric catalog. Choose only",
    "metrics that answer it — extra metrics are noise, not thoroughness.",
    "",
    "CATALOG",
    ...rows,
    "",
    `Today is ${today}. Dates are inclusive YYYY-MM-DD.`,
    'If the question names no period, use the last 30 days ending today, granularity "day".',
    "Set granularity null for a total or a ranking over the whole window; use a",
    "bucket only when the question asks how something changed over time.",
    "Set groupBy only when the question asks to compare across that dimension.",
    "A metric can only be grouped by the dimensions listed beside it above.",
    "",
    "QUESTION",
    question,
  ].join("\n");
}

export const ANSWER_PROMPT_VERSION = "answer@1";

/** Second call: the rows are in hand, the model words them. Kept separate from
 *  the translation so a bad ANSWER cannot be mistaken for a bad QUERY — the
 *  audit shows which of the two calls went wrong. */
export function askAnswerPrompt(question: string, draft: AskQueryDraft, rowsJson: string): string {
  return [
    "Answer the question from these query results. Two or three sentences, plain",
    "and quantified. Use only the numbers given; if they do not answer the",
    "question, say exactly what is missing instead of guessing.",
    "Do not describe the query — the reader can already see it.",
    "",
    `QUESTION: ${question}`,
    `QUERY: ${JSON.stringify(draft)}`,
    `RESULTS: ${rowsJson}`,
  ].join("\n");
}
