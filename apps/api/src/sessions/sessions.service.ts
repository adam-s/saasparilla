// GET /sessions and GET /sessions/:id. The list is keyset-paginated on
// (sort value, id): the sort value comes back from Postgres as a string and
// goes into the cursor unchanged, so a page boundary can never land between
// two rows because a numeric round-trip lost a digit.
import { Inject, Injectable } from "@nestjs/common";
import type { Pool } from "pg";
import { CursorError, decodeCursor, encodeCursor, isDescendantPath, toolCategory } from "core";
import { iso } from "../common/dates.ts";
import { ApiError } from "../common/errors.ts";
import { PG_POOL } from "../db.ts";

export type SortField = "started_at" | "duration" | "tokens" | "cost";

export interface ListParams {
  limit: number;
  cursor: string | null;
  sort: SortField;
  desc: boolean;
  projectPath?: string;
  shape?: string;
  model?: string;
  start?: string;
  end?: string;
  q?: string;
}

export interface SessionRow {
  id: string;
  title: string | null;
  project: { id: string; name: string };
  startedAt: string | null;
  endedAt: string | null;
  durationSec: number;
  turnCount: number;
  model: string | null;
  gitBranch: string | null;
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number };
  estCostUsd: number | null;
  shape: string | null;
}

export interface TurnRow {
  idx: number;
  startedAt: string | null;
  endedAt: string | null;
  promptChars: number | null;
  tokens: { input: number; output: number };
  toolCalls: Array<{
    id: string;
    name: string;
    category: string;
    startedAt: string | null;
    durationMs: number | null;
    isError: boolean;
  }>;
}

export interface SessionDetail extends SessionRow {
  ccVersion: string | null;
  sidechainToolCalls: number;
  shapeEvidence: string[];
}

// `cost` sorts nulls as 0. NULLS LAST has no representable keyset value, and
// an unknown cost sitting with the free sessions is the least surprising of
// the available answers; the cell still renders "–", never 0.
const SORT_EXPR: Record<SortField, string> = {
  started_at: "extract(epoch from s.started_at)",
  duration: "extract(epoch from (s.ended_at - s.started_at))",
  tokens: "(s.input_tokens + s.output_tokens)",
  cost: "coalesce(s.est_cost_usd, 0)",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RawSession {
  id: string;
  title: string | null;
  project_id: string;
  project_name: string;
  model: string | null;
  git_branch: string | null;
  cc_version: string | null;
  started_at: Date;
  ended_at: Date;
  duration_sec: string;
  turn_count: number;
  input_tokens: string;
  output_tokens: string;
  cache_read_tokens: string;
  cache_creation_tokens: string;
  est_cost_usd: string | null;
  shape: string | null;
  shape_evidence: unknown;
  sidechain_tool_calls: number;
  sort_key?: string;
}

const SESSION_COLUMNS = `s.id, s.title, s.project_id, p.name as project_name, s.model,
         s.git_branch, s.cc_version, s.started_at, s.ended_at, s.turn_count,
         s.input_tokens, s.output_tokens, s.cache_read_tokens, s.cache_creation_tokens,
         s.est_cost_usd, s.shape, s.shape_evidence, s.sidechain_tool_calls,
         extract(epoch from (s.ended_at - s.started_at)) as duration_sec`;
const SESSION_FROM = `from sessions s join projects p on p.id = s.project_id`;

function toRow(r: RawSession): SessionRow {
  return {
    id: r.id,
    title: r.title,
    project: { id: r.project_id, name: r.project_name },
    startedAt: iso(r.started_at),
    endedAt: iso(r.ended_at),
    durationSec: Math.round(Number(r.duration_sec)),
    turnCount: r.turn_count,
    model: r.model,
    gitBranch: r.git_branch,
    tokens: {
      input: Number(r.input_tokens),
      output: Number(r.output_tokens),
      cacheRead: Number(r.cache_read_tokens),
      cacheCreation: Number(r.cache_creation_tokens),
    },
    estCostUsd: r.est_cost_usd === null ? null : Number(r.est_cost_usd),
    shape: r.shape,
  };
}

@Injectable()
export class SessionsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async list(
    params: ListParams,
    tz: string,
  ): Promise<{ sessions: SessionRow[]; nextCursor: string | null }> {
    const values: unknown[] = [];
    const add = (value: unknown): string => `$${values.push(value)}`;
    const where: string[] = [];

    if (params.projectPath !== undefined) {
      const all = await this.pool.query<{ id: string; path: string }>("select id, path from projects");
      const ids = all.rows.filter((r) => isDescendantPath(r.path, params.projectPath!)).map((r) => r.id);
      if (ids.length === 0) return { sessions: [], nextCursor: null };
      where.push(`s.project_id = any(${add(ids)})`);
    }
    if (params.shape !== undefined) where.push(`s.shape = ${add(params.shape)}`);
    if (params.model !== undefined) where.push(`s.model = ${add(params.model)}`);
    if (params.start !== undefined)
      where.push(`s.started_at >= (${add(params.start)}::date)::timestamp at time zone ${add(tz)}`);
    if (params.end !== undefined)
      where.push(`s.started_at < ((${add(params.end)}::date) + 1)::timestamp at time zone ${add(tz)}`);
    // position() over ilike: no LIKE metacharacters to escape, same index-less
    // scan either way at this data size
    if (params.q !== undefined)
      where.push(`position(lower(${add(params.q)}) in lower(coalesce(s.title, ''))) > 0`);

    const sortExpr = SORT_EXPR[params.sort];
    const direction = params.desc ? "desc" : "asc";
    if (params.cursor !== null) {
      const { sortKey, id } = this.decode(params.cursor);
      where.push(
        `(${sortExpr}, s.id) ${params.desc ? "<" : ">"} (${add(sortKey)}::numeric, ${add(id)}::uuid)`,
      );
    }

    const res = await this.pool.query<RawSession>(
      `select ${SESSION_COLUMNS}, ${sortExpr} as sort_key ${SESSION_FROM}
       ${where.length > 0 ? `where ${where.join(" and ")}` : ""}
       order by ${sortExpr} ${direction}, s.id ${direction}
       limit ${add(params.limit + 1)}`,
      values,
    );

    const hasMore = res.rows.length > params.limit;
    const page = hasMore ? res.rows.slice(0, params.limit) : res.rows;
    const last = page[page.length - 1];
    return {
      sessions: page.map(toRow),
      nextCursor:
        hasMore && last !== undefined
          ? encodeCursor({ sortKey: String(last.sort_key ?? ""), id: last.id })
          : null,
    };
  }

  async detail(id: string): Promise<{ session: SessionDetail; turns: TurnRow[] }> {
    // an id that is not a uuid cannot exist; answering 404 keeps the contract
    // (and keeps Postgres from raising 22P02 as a 500)
    if (!UUID_RE.test(id)) throw this.notFound(id);

    const res = await this.pool.query<RawSession>(
      `select ${SESSION_COLUMNS} ${SESSION_FROM} where s.id = $1`,
      [id],
    );
    const raw = res.rows[0];
    if (raw === undefined) throw this.notFound(id);

    const [turns, calls] = await Promise.all([
      this.pool.query<{
        idx: number;
        started_at: Date;
        ended_at: Date | null;
        prompt_chars: number | null;
        input_tokens: string | null;
        output_tokens: string | null;
      }>(
        `select idx, started_at, ended_at, prompt_chars, input_tokens, output_tokens
           from turns where session_id = $1 order by idx`,
        [id],
      ),
      this.pool.query<{
        id: string;
        turn_idx: number;
        name: string;
        started_at: Date;
        duration_ms: number | null;
        is_error: boolean;
      }>(
        `select id, turn_idx, name, started_at, duration_ms, is_error
           from tool_calls where session_id = $1 order by started_at, id`,
        [id],
      ),
    ]);

    const byTurn = new Map<number, TurnRow["toolCalls"]>();
    for (const call of calls.rows) {
      const list = byTurn.get(call.turn_idx) ?? [];
      list.push({
        id: call.id,
        name: call.name,
        category: toolCategory(call.name),
        startedAt: iso(call.started_at),
        durationMs: call.duration_ms,
        isError: call.is_error,
      });
      byTurn.set(call.turn_idx, list);
    }

    const evidence = Array.isArray(raw.shape_evidence) ? (raw.shape_evidence as string[]) : [];
    return {
      session: {
        ...toRow(raw),
        ccVersion: raw.cc_version,
        sidechainToolCalls: raw.sidechain_tool_calls,
        shapeEvidence: evidence,
      },
      turns: turns.rows.map((t) => ({
        idx: t.idx,
        startedAt: iso(t.started_at),
        endedAt: iso(t.ended_at),
        promptChars: t.prompt_chars,
        tokens: { input: Number(t.input_tokens ?? 0), output: Number(t.output_tokens ?? 0) },
        toolCalls: byTurn.get(t.idx) ?? [],
      })),
    };
  }

  private notFound(id: string): ApiError {
    // the id is echoed back, so it is trimmed and stripped of control
    // characters first — a 404 message is not a place to reflect raw input
    const shown = id.slice(0, 64).replace(/[\p{C}]/gu, "");
    return new ApiError("NOT_FOUND", `No session with id '${shown}'.`, { field: "id" });
  }

  /**
   * The cursor is unsigned base64url JSON, so a client can put anything in it.
   * Both components are cast in SQL (`::numeric`, `::uuid`), and a cast that
   * fails is a Postgres error — i.e. a forged cursor answering 500 instead of
   * 400. The envelope decoding is not the validation; this is.
   */
  private decode(cursor: string): { sortKey: string; id: string } {
    let payload;
    try {
      payload = decodeCursor(cursor);
    } catch (e) {
      if (e instanceof CursorError) throw this.badCursor(e.message);
      throw e;
    }
    const sortKey = String(payload.sortKey);
    // the length cap is load-bearing: Node's 16 KB header limit incidentally
    // stops a 20k-digit sortKey from overflowing Postgres numeric today, but
    // behind a proxy with a larger URL limit that 500 comes back
    if (sortKey.length > 40 || !/^-?\d+(\.\d+)?$/.test(sortKey))
      throw this.badCursor("its sort key is not a number");
    if (!UUID_RE.test(payload.id)) throw this.badCursor("its id is not a session id");
    return { sortKey, id: payload.id };
  }

  private badCursor(why: string): ApiError {
    return new ApiError("INVALID_CURSOR", `Cursor is not usable: ${why}. Omit it to start over.`, {
      field: "cursor",
    });
  }
}
