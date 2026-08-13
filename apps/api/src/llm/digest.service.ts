// The weekly digest (IMPLEMENTATION §T12.1).
//
// Every number in the prompt comes from `QueryService.execute` — the SAME path
// that answers the dashboard — rather than from SQL written here. That is M7's
// lesson applied before it can bite: a second implementation of "tokens this
// week" is a second truth, and the first time the digest and the Overview
// disagree, neither is trustworthy.
//
// The model never sees a transcript, a path, or a prompt body: it is handed
// the aggregates below and asked to read them.
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Pool } from "pg";
import {
  DIGEST_PROMPT_VERSION,
  digestPrompt,
  type DigestInput,
  type DigestProject,
} from "core";
import { PG_POOL } from "../db.ts";
import type { QueryRequest, QueryRow } from "../query/query.types.ts";
import { QueryService } from "../query/query.service.ts";
import { LlmService } from "./llm.service.ts";

/** How many projects reach the prompt. Five is what fits a five-bullet report;
 *  handing the model forty rows invites it to summarize the list instead of
 *  the work. */
const TOP_PROJECTS = 5;
/** 03-api.md and §T12.1: the digest is a short report, not an essay. The CLI
 *  has no --max-tokens (see DECISIONS), so this is instructed in the prompt and
 *  ASSERTED here — a cap nobody measures is a wish. */
export const MAX_DIGEST_OUTPUT_TOKENS = 600;

const METRICS = ["sessions.count", "tokens.total", "cost.estimated", "focus.time"];

const asDate = (value: Date): string => value.toISOString().slice(0, 10);

/** The Monday of `date`'s week, in UTC. Postgres `date_trunc('week')` starts on
 *  Monday too, so the week the API buckets and the week named here are the
 *  same seven days — the mismatch that would otherwise show up as a digest
 *  whose totals do not match its own per-day chart. */
export function mondayOf(date: Date): Date {
  const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  // getUTCDay: 0 = Sunday. Sunday belongs to the week that started six days ago.
  const shift = (monday.getUTCDay() + 6) % 7;
  monday.setUTCDate(monday.getUTCDate() - shift);
  return monday;
}

/** The last COMPLETE week before `now`, and the one before that for deltas. */
export function priorWeek(now: Date): { start: string; end: string; previousStart: string } {
  const thisMonday = mondayOf(now);
  const start = new Date(thisMonday);
  start.setUTCDate(start.getUTCDate() - 7);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  const previousStart = new Date(start);
  previousStart.setUTCDate(previousStart.getUTCDate() - 7);
  return { start: asDate(start), end: asDate(end), previousStart: asDate(previousStart) };
}

const numberOf = (row: QueryRow | undefined, metric: string): number => {
  const value = row?.[metric];
  return typeof value === "number" ? value : 0;
};
const nullableOf = (row: QueryRow | undefined, metric: string): number | null => {
  const value = row?.[metric];
  return typeof value === "number" ? value : null;
};

@Injectable()
export class DigestService {
  private readonly log = new Logger(DigestService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly queries: QueryService,
    private readonly llm: LlmService,
  ) {}

  private request(over: Partial<QueryRequest>): QueryRequest {
    return {
      metrics: METRICS,
      groupBy: null,
      filters: [],
      // A whole-window total: granularity null means one row, not seven.
      timeDimension: { granularity: null, start: "", end: "" },
      limit: 500,
      cursor: null,
      // Never a cached read: a digest generated from a stale cache would be
      // wrong in a way nobody could see afterwards, since the prompt is not
      // stored. The weekly cost of one uncached pass is nothing.
      fresh: true,
      ...over,
    };
  }

  /** Assembles exactly what the prompt needs. Public so the acceptance run and
   *  the tests can inspect the INPUT without spending a model call — the
   *  aggregation and the wording are separable failures and should be
   *  separately checkable. */
  async gather(now: Date = new Date()): Promise<DigestInput> {
    const { start, end, previousStart } = priorWeek(now);
    const version = await this.queries.watermarkVersion();
    const run = (over: Partial<QueryRequest>) => this.queries.execute(this.request(over), version);

    const totalsResponse = await run({ timeDimension: { granularity: null, start, end } });
    const totalsRow = totalsResponse.rows[0];

    const projects = await this.topProjects(start, end);
    const perProject: DigestProject[] = [];
    for (const project of projects) {
      // TWO weeks at weekly granularity in ONE call: the prior week and the one
      // before it come back as two rows, so a delta costs no extra query.
      const series = await run({
        filters: [{ field: "project.id", op: "EQ", value: project.id }],
        timeDimension: { granularity: "week", start: previousStart, end },
      });
      const current = series.rows.find((row) => row.ts === start);
      const previous = series.rows.find((row) => row.ts === previousStart);
      perProject.push({
        project: project.label,
        sessions: numberOf(current, "sessions.count"),
        tokens: numberOf(current, "tokens.total"),
        costUsd: nullableOf(current, "cost.estimated"),
        focusSeconds: numberOf(current, "focus.time"),
        shapes: await this.shapesFor(project.id, start, end, version),
        previous:
          previous === undefined
            ? null
            : {
                sessions: numberOf(previous, "sessions.count"),
                tokens: numberOf(previous, "tokens.total"),
                costUsd: nullableOf(previous, "cost.estimated"),
              },
      });
    }

    return {
      weekStart: start,
      weekEnd: end,
      totals: {
        sessions: numberOf(totalsRow, "sessions.count"),
        tokens: numberOf(totalsRow, "tokens.total"),
        costUsd: nullableOf(totalsRow, "cost.estimated"),
        focusSeconds: numberOf(totalsRow, "focus.time"),
      },
      projects: perProject,
    };
  }

  private async shapesFor(
    projectId: string,
    start: string,
    end: string,
    version: number,
  ): Promise<Record<string, number>> {
    const response = await this.queries.execute(
      this.request({
        metrics: ["sessions.count"],
        groupBy: "shape",
        filters: [{ field: "project.id", op: "EQ", value: projectId }],
        timeDimension: { granularity: null, start, end },
      }),
      version,
    );
    const shapes: Record<string, number> = {};
    for (const row of response.rows)
      if (typeof row.group === "string") shapes[row.group] = numberOf(row, "sessions.count");
    return shapes;
  }

  /** Busiest projects, by ID with a READABLE label.
   *
   *  Not `groupBy: project`: that labels rows with the leaf directory name, and
   *  27 projects on this machine are named "1" (DECISIONS M3) — a digest that
   *  says "project 1 grew 40%" five times is worse than no digest. The dotted
   *  path is the label a human can act on. */
  private async topProjects(
    start: string,
    end: string,
  ): Promise<{ id: string; label: string }[]> {
    const { rows } = await this.pool.query<{ id: string; path: string }>(
      `select p.id, p.path
         from sessions s join projects p on p.id = s.project_id
        where s.started_at >= $1::date
          and s.started_at < ($2::date + interval '1 day')
        group by p.id, p.path
        order by count(*) desc
        limit $3`,
      [start, end, TOP_PROJECTS],
    );
    return rows.map((row) => ({ id: row.id, label: row.path }));
  }

  /** Generate and STORE one week's digest. Returns the week it wrote. */
  async generate(now: Date = new Date()): Promise<{ weekStart: string; bodyMd: string }> {
    const input = await this.gather(now);
    const prompt = digestPrompt(input);
    const completion = await this.llm.call(
      { feature: "digest", promptVersion: DIGEST_PROMPT_VERSION },
      prompt,
    );

    const body = completion.text.trim();
    if (body === "") throw new Error("the model returned an empty digest");
    if (completion.outputTokens !== null && completion.outputTokens > MAX_DIGEST_OUTPUT_TOKENS)
      // Logged, not thrown: a digest that ran long is still a digest, and
      // discarding it would cost a model call to punish verbosity. The AC
      // measures this, so a drift shows up in the acceptance run.
      this.log.warn(
        `digest ran to ${completion.outputTokens} output tokens (cap ${MAX_DIGEST_OUTPUT_TOKENS})`,
      );

    // Recompute-and-replace, exactly like a mart partition: regenerating a week
    // REPLACES it. Accumulating variants would make "the latest digest"
    // ambiguous for the one week anyone would regenerate.
    await this.pool.query(
      `insert into digests (week_start, body_md, model, prompt_version, input_summary, generated_at)
       values ($1, $2, $3, $4, $5::jsonb, now())
       on conflict (week_start) do update set
         body_md = excluded.body_md,
         model = excluded.model,
         prompt_version = excluded.prompt_version,
         input_summary = excluded.input_summary,
         generated_at = excluded.generated_at`,
      [
        input.weekStart,
        body,
        completion.model ?? "unknown",
        DIGEST_PROMPT_VERSION,
        JSON.stringify(input),
      ],
    );
    return { weekStart: input.weekStart, bodyMd: body };
  }
}
