// "Ask your usage" (IMPLEMENTATION §T12.2 · 03-api.md §POST /ask).
//
// The model never touches the database and never states a number it was not
// given. It writes a QUERY; we validate that query with the SAME validator that
// guards `POST /query`, execute it through the SAME service the dashboard uses,
// and hand the resulting rows back for one sentence of wording. That split is
// the whole design: the UI shows the executed query beside the answer, so a
// wrong reading is visible rather than merely plausible.
//
// Two model calls per ask (three when the first draft is rejected and the one
// permitted re-prompt fires). 03-api.md sets that budget; §T12.2's "one LLM
// call per ask" is the older number and loses on precedence.
import { Injectable, Logger } from "@nestjs/common";
import {
  ANSWER_PROMPT_VERSION,
  ASK_PROMPT_VERSION,
  askAnswerPrompt,
  askQueryPrompt,
  askSchema,
  type AskQueryDraft,
  type PromptMetric,
} from "core";
import { todayIn } from "../common/dates.ts";
import { ApiError } from "../common/errors.ts";
import { METRICS } from "../query/metrics.catalog.ts";
import { QueryService } from "../query/query.service.ts";
import type { QueryRequest, QueryRow } from "../query/query.types.ts";
import { validateQuery } from "../query/query.validate.ts";
import { LlmService } from "./llm.service.ts";
import { extractJson } from "./provider.ts";

/** 03-api.md: the model may be asked twice at most, so at most three calls
 *  including the answering one. A cap nobody counts is a wish, so the loop
 *  below is bounded by this rather than by a `while`. */
export const MAX_TRANSLATION_ATTEMPTS = 2;
/** The page size is OURS, never the model's: letting a question choose its own
 *  limit is how one ask costs a full table scan. */
export const ASK_LIMIT = 50;
/** Rows handed to the wording call. Equal to ASK_LIMIT today — kept as its own
 *  name because the reason differs (prompt size, not query cost) and one of the
 *  two will move first. */
export const MAX_ROWS_TO_MODEL = 50;
/** 03-api.md gives each /ask call max_tokens 400. The claude CLI exposes no
 *  such flag (DECISIONS, T12.0), so on the default provider it is prompt-shaped
 *  and MEASURED here — an overrun is logged, not thrown, exactly as the digest
 *  treats its own cap. */
export const MAX_ASK_OUTPUT_TOKENS = 400;

/** The 422 body, verbatim from 03-api.md. Quoted spec copy, not paraphrased. */
export const UNTRANSLATABLE =
  "couldn't translate that question — try naming a metric, project, or time range";

export interface AskResult {
  answer: string;
  /** The body that actually ran — normalized, so what the UI shows is what the
   *  server executed rather than what the model proposed. */
  query: QueryRequest;
  rows: QueryRow[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The catalog as the prompt wants it. METRICS is structurally a PromptMetric
 *  list already; this exists so the compiler says so, and so a catalog field
 *  the prompt must not see cannot arrive by accident. */
export function promptCatalog(): PromptMetric[] {
  return METRICS.map((metric) => ({
    id: metric.id,
    name: metric.name,
    unit: metric.unit,
    description: metric.description,
    groupBys: metric.groupBys,
  }));
}

@Injectable()
export class AskService {
  private readonly log = new Logger(AskService.name);

  constructor(
    private readonly queries: QueryService,
    private readonly llm: LlmService,
  ) {}

  async ask(question: string, now: Date = new Date()): Promise<AskResult> {
    if (!this.llm.available)
      throw new ApiError(
        "LLM_UNAVAILABLE",
        `No LLM provider is available (resolved '${this.llm.providerName}'). ` +
          "Ask is disabled; every other endpoint works unchanged.",
      );

    const { request, draft } = await this.translate(question, now);

    const version = await this.queries.watermarkVersion();
    const response = await this.queries.execute(request, version);
    const rows = response.rows;

    const completion = await this.llm.call(
      { feature: "ask", promptVersion: ANSWER_PROMPT_VERSION },
      askAnswerPrompt(question, draft, JSON.stringify(rows.slice(0, MAX_ROWS_TO_MODEL))),
    );
    this.warnIfLong(completion.outputTokens, "answer");

    const answer = completion.text.trim();
    // An empty answer with rows in hand is a provider fault, not a bad
    // question: a 422 here would tell the user to rephrase something that was
    // translated perfectly well.
    if (answer === "")
      throw new ApiError("INTERNAL", "The model returned an empty answer. Check the API logs.");

    return { answer, query: request, rows };
  }

  /** Question → a validated `/query` body, with ONE re-prompt.
   *
   *  The re-prompt carries the validator's own message back to the model. That
   *  message already says what IS valid (03-api.md's rule for every error the
   *  API emits), which makes it the best correction text available and means
   *  the two halves cannot drift: change the validator's wording and the model
   *  is corrected in the new wording. */
  private async translate(
    question: string,
    now: Date,
  ): Promise<{ request: QueryRequest; draft: AskQueryDraft }> {
    const catalog = promptCatalog();
    const schema = askSchema(catalog);
    // The server's calendar day: `/query` interprets every date in the server
    // timezone, so "today" must mean the same day to the model and to the
    // executor. UTC here would name yesterday for half of every day west of it.
    const today = todayIn(this.queries.timezone, now);
    const base = askQueryPrompt(question, catalog, today);

    let prompt = base;
    let rejection = "the model returned nothing usable";

    for (let attempt = 1; attempt <= MAX_TRANSLATION_ATTEMPTS; attempt++) {
      const completion = await this.llm.call(
        { feature: "ask", promptVersion: ASK_PROMPT_VERSION },
        prompt,
        { schema },
      );
      this.warnIfLong(completion.outputTokens, "translation");

      // With a schema the object arrives parsed (`structured_output` on the CLI,
      // a tool-use block on the SDK); the text path is the fallback for a
      // provider that answers in prose anyway.
      const raw = completion.structured ?? extractJson(completion.text);
      try {
        if (!isRecord(raw)) throw new ApiError("VALIDATION", "Body must be a JSON object.");
        const request = validateQuery({
          ...raw,
          // Ours, always — overwriting rather than merging, so a model that
          // sets `limit: 500` or `fresh: true` cannot spend more than an ask
          // is allowed to spend.
          limit: ASK_LIMIT,
          cursor: null,
          fresh: false,
        });
        return {
          request,
          draft: {
            metrics: request.metrics,
            groupBy: request.groupBy,
            timeDimension: request.timeDimension,
            // IN is not in the model-facing schema (core/prompts.ts), so every
            // value here is a string; the cast records that, it does not assume
            // it — a non-string would have to come from the model, and the
            // schema is what rules it out.
            filters: request.filters.map((filter) => ({
              field: filter.field,
              op: filter.op,
              value: String(filter.value),
            })),
          },
        };
      } catch (error) {
        rejection = error instanceof ApiError ? error.message : (error as Error).message;
        this.log.warn(`ask: draft rejected on attempt ${attempt}/${MAX_TRANSLATION_ATTEMPTS}: ${rejection}`);
        prompt = `${base}\n\nYour previous answer was rejected: ${rejection}\nReturn a corrected query.`;
      }
    }

    // Spec status: 422, not 400. The CLIENT's request was fine — it is the
    // translation that failed, and re-sending the same question verbatim after
    // a rephrase is exactly what the message asks for.
    throw new ApiError("VALIDATION", UNTRANSLATABLE, { reason: rejection }, 422);
  }

  private warnIfLong(outputTokens: number | null, step: string): void {
    if (outputTokens !== null && outputTokens > MAX_ASK_OUTPUT_TOKENS)
      this.log.warn(
        `ask ${step} ran to ${outputTokens} output tokens (cap ${MAX_ASK_OUTPUT_TOKENS})`,
      );
  }
}
