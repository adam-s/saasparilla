// Re-assembles a whole session from its records and upserts it. Import unit
// is the WHOLE session (cheap at personal scale; re-assembly beats
// incremental state for correctness): sessions upsert, turns/tool_calls
// delete+reinsert, all in one transaction — so importing twice yields
// identical rows.
import { Injectable, Logger } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import {
  assembleSession,
  classifySession,
  estimateCostUsd,
  type AssembledSession,
  type RawRecord,
} from "core";
import { projectFromDirName } from "./project-path.ts";
import { redactString } from "./redact.ts";

/**
 * Free text off the transcript, redacted before it is stored. The scan path
 * writes Postgres directly (it is the bulk path, not the event path), so the
 * scrubber never sees these strings — and "a secret in a session title is
 * stored redacted" must be true of the place session titles actually come
 * from. AI-generated titles quote the work, and the work sometimes quotes a
 * key.
 */
const clean = (value: string | null): string | null =>
  value === null ? null : redactString(value).value;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The transcript format is internal and can drift, so a field named `uuid` is
 * not guaranteed to hold one. Anything else becomes null rather than failing
 * the whole session's import on a type error.
 */
const asUuid = (value: string | null): string | null =>
  value !== null && UUID_RE.test(value) ? value : null;

export interface ImportResult {
  sessionId: string;
  turns: number;
  toolCalls: number;
  unrecognized: Record<string, number>;
  malformedLines: number;
}

@Injectable()
export class ImporterService {
  private readonly log = new Logger(ImporterService.name);

  constructor(private readonly pool: Pool) {}

  /**
   * @param pathSessionId the uuid derived from the file path — authoritative.
   * Subagent transcripts carry their OWN sessionId in their records, so
   * trusting the records would split one session into several.
   */
  async importSession(
    projectDirName: string,
    pathSessionId: string,
    records: RawRecord[],
    malformedLines: number,
  ): Promise<ImportResult> {
    const assembled = assembleSession(records, malformedLines);
    const sessionId = asUuid(pathSessionId) ?? asUuid(assembled.sessionId);
    if (sessionId === null)
      throw new Error(
        `no usable session UUID (path=${pathSessionId}, record sessionId=${assembled.sessionId ?? "none"})`,
      );
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await this.upsertProject(client, projectDirName);
      await this.upsertSession(client, projectDirName, sessionId, assembled);
      await this.replaceChildren(client, sessionId, assembled);
      await client.query("commit");
    } catch (e) {
      await client.query("rollback");
      throw e;
    } finally {
      client.release();
    }
    return {
      sessionId,
      turns: assembled.turns.length,
      toolCalls: assembled.turns.reduce((n, t) => n + t.toolCalls.length, 0),
      unrecognized: assembled.unrecognizedByType,
      malformedLines: assembled.malformedLines,
    };
  }

  private async upsertProject(client: PoolClient, dirName: string): Promise<void> {
    const p = projectFromDirName(dirName);
    await client.query(
      `insert into projects (id, path, name) values ($1, $2, $3)
       on conflict (id) do update set path = excluded.path, name = excluded.name`,
      [p.id, p.path, p.name],
    );
  }

  private async upsertSession(
    client: PoolClient,
    projectDirName: string,
    sessionId: string,
    s: AssembledSession,
  ): Promise<void> {
    const { shape, evidence } = classifySession(s);
    const cost = estimateCostUsd(s.model, {
      inputTokens: s.inputTokens,
      outputTokens: s.outputTokens,
      cacheReadTokens: s.cacheReadTokens,
      cacheCreationTokens: s.cacheCreationTokens,
    });
    await client.query(
      `insert into sessions (
         id, project_id, title, model, git_branch, cc_version, started_at, ended_at,
         turn_count, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens,
         est_cost_usd, shape, shape_evidence, sidechain_tool_calls)
       values ($1,$2,$3,$4,$5,$6,to_timestamp($7/1000.0),to_timestamp($8/1000.0),
               $9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17)
       on conflict (id) do update set
         project_id = excluded.project_id, title = excluded.title, model = excluded.model,
         git_branch = excluded.git_branch, cc_version = excluded.cc_version,
         started_at = excluded.started_at, ended_at = excluded.ended_at,
         turn_count = excluded.turn_count, input_tokens = excluded.input_tokens,
         output_tokens = excluded.output_tokens, cache_read_tokens = excluded.cache_read_tokens,
         cache_creation_tokens = excluded.cache_creation_tokens,
         est_cost_usd = excluded.est_cost_usd, shape = excluded.shape,
         shape_evidence = excluded.shape_evidence,
         sidechain_tool_calls = excluded.sidechain_tool_calls`,
      [
        sessionId,
        projectDirName,
        clean(s.title),
        s.model,
        clean(s.gitBranch),
        s.ccVersion,
        s.startedAt,
        s.endedAt,
        s.turns.length,
        s.inputTokens,
        s.outputTokens,
        s.cacheReadTokens,
        s.cacheCreationTokens,
        cost,
        shape,
        JSON.stringify(evidence),
        s.sidechainToolCalls,
      ],
    );
  }

  private async replaceChildren(
    client: PoolClient,
    sessionId: string,
    s: AssembledSession,
  ): Promise<void> {
    await client.query("delete from turns where session_id = $1", [sessionId]);
    await client.query("delete from tool_calls where session_id = $1", [sessionId]);
    for (const turn of s.turns) {
      await client.query(
        `insert into turns (session_id, idx, prompt_uuid, prompt_chars, started_at, ended_at,
                            input_tokens, output_tokens)
         values ($1,$2,$3,$4,to_timestamp($5/1000.0),
                 case when $6::bigint is null then null else to_timestamp($6/1000.0) end,$7,$8)`,
        [
          sessionId,
          turn.idx,
          asUuid(turn.promptUuid),
          turn.promptChars,
          turn.startedAt,
          turn.endedAt,
          turn.inputTokens,
          turn.outputTokens,
        ],
      );
      for (const call of turn.toolCalls) {
        await client.query(
          `insert into tool_calls (id, session_id, turn_idx, name, file_path, started_at,
                                   duration_ms, is_error)
           values ($1,$2,$3,$4,$5,to_timestamp($6/1000.0),$7,$8)
           on conflict (id) do update set
             session_id = excluded.session_id, turn_idx = excluded.turn_idx,
             name = excluded.name, file_path = excluded.file_path,
             started_at = excluded.started_at, duration_ms = excluded.duration_ms,
             is_error = excluded.is_error`,
          [
            call.id,
            sessionId,
            turn.idx,
            call.name,
            clean(call.filePath), // a path can carry a token in a query string

            call.startedAt,
            call.durationMs,
            call.isError,
          ],
        );
      }
    }
  }
}
