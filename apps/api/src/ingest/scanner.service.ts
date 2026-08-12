// Transcript scan (02-data-plane.md §Transcript scan behavior).
//
// The layout on this machine is TWO levels, not one:
//   <projects>/<munged-dir>/<session-uuid>.jsonl              — the session
//   <projects>/<munged-dir>/<session-uuid>/subagents/*.jsonl  — its subagents
// A single-level readdir silently drops every subagent file (40% of files
// here), which zeroes sidechain token and tool-call attribution. So a
// "session" is the parent file PLUS its subagent files, imported together as
// one unit, keyed by the path-derived uuid — subagent records carry their own
// sessionId, so the path is the only reliable parent key.
//
// Deleted transcripts keep their Postgres rows: the scan never deletes.
import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { Injectable, Logger } from "@nestjs/common";
import type { Pool } from "pg";
import { countNonEmptyLines, parseFile, type RawRecord } from "core";
import {
  ingestScanDuration,
  ingestSessionsUpserted,
  ingestUnrecognized,
  recordTypeLabel,
  setNewestIngestedMtime,
} from "../common/metrics/registry.ts";
import { ImporterService } from "./importer.service.ts";

export interface SweepResult {
  filesSeen: number;
  filesChanged: number;
  sessionsUpserted: number;
  unrecognized: Record<string, number>;
  malformedLines: number;
  errors: string[];
  newestMtimeMs: number | null;
}

interface SessionFiles {
  projectDir: string;
  sessionId: string;
  paths: string[];
}

export function defaultProjectsDir(): string {
  return process.env["CLAUDE_PROJECTS_DIR"] ?? join(homedir(), ".claude", "projects");
}

@Injectable()
export class ScannerService {
  private readonly log = new Logger(ScannerService.name);

  constructor(
    private readonly pool: Pool,
    private readonly importer: ImporterService,
  ) {}

  /**
   * Metrics wrap the sweep rather than living inside it: a sweep that dies on
   * an unreadable root still took time, and a timer that only records the
   * happy path makes a broken scanner look fast.
   */
  async sweep(rootDir: string = defaultProjectsDir()): Promise<SweepResult> {
    const stopTimer = ingestScanDuration.startTimer();
    try {
      const result = await this.sweepOnce(rootDir);
      ingestSessionsUpserted.inc(result.sessionsUpserted);
      for (const [type, count] of Object.entries(result.unrecognized))
        ingestUnrecognized.inc({ record_type: recordTypeLabel.value(type) }, count);
      setNewestIngestedMtime(result.newestMtimeMs);
      return result;
    } finally {
      stopTimer();
    }
  }

  private async sweepOnce(rootDir: string): Promise<SweepResult> {
    const result: SweepResult = {
      filesSeen: 0,
      filesChanged: 0,
      sessionsUpserted: 0,
      unrecognized: {},
      malformedLines: 0,
      errors: [],
      newestMtimeMs: null,
    };

    let projectDirs: string[];
    try {
      projectDirs = (await readdir(rootDir, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch (e) {
      result.errors.push(`cannot read ${rootDir}: ${(e as Error).message}`);
      return result;
    }

    for (const projectDir of projectDirs) {
      let sessions: SessionFiles[];
      try {
        sessions = await this.collectSessions(join(rootDir, projectDir), projectDir);
      } catch (e) {
        result.errors.push(`cannot read ${projectDir}: ${(e as Error).message}`);
        continue;
      }
      for (const session of sessions) {
        try {
          await this.scanSession(session, result);
        } catch (e) {
          result.errors.push(`${session.sessionId}: ${(e as Error).message}`);
        }
      }
    }

    if (result.sessionsUpserted > 0) {
      await this.pool.query(
        `update ingest_watermark
            set version = version + 1,
                last_mtime = greatest(coalesce(last_mtime, 'epoch'::timestamptz),
                                      to_timestamp($1/1000.0))
          where id = 1`,
        [result.newestMtimeMs ?? Date.now()],
      );
    }
    // Heartbeat on EVERY completed sweep, upserts or not: "ingest last
    // confirmed the disk state at T" is what the freshness line reports, and
    // an idle afternoon must not read as a dead ingest.
    await this.pool.query(`update ingest_watermark set last_scan_at = now() where id = 1`);
    return result;
  }

  /** Groups a project directory's files into one entry per session. */
  private async collectSessions(dirPath: string, projectDir: string): Promise<SessionFiles[]> {
    const byId = new Map<string, SessionFiles>();
    const add = (sessionId: string, path: string): void => {
      const existing = byId.get(sessionId);
      if (existing === undefined) byId.set(sessionId, { projectDir, sessionId, paths: [path] });
      else existing.paths.push(path);
    };

    for (const entry of await readdir(dirPath, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        add(basename(entry.name, ".jsonl"), join(dirPath, entry.name));
        continue;
      }
      if (!entry.isDirectory()) continue;
      // <session-uuid>/subagents/*.jsonl — the directory name IS the parent id
      const subDir = join(dirPath, entry.name, "subagents");
      let subFiles: string[];
      try {
        subFiles = (await readdir(subDir)).filter((f) => f.endsWith(".jsonl"));
      } catch {
        continue; // no subagents directory: nothing to collect
      }
      for (const file of subFiles) add(entry.name, join(subDir, file));
    }
    return [...byId.values()];
  }

  private async scanSession(session: SessionFiles, result: SweepResult): Promise<void> {
    // A session re-imports when ANY of its files changed; the parent and its
    // subagents assemble into one row, so they must move together.
    let changed = false;
    const stats: { path: string; size: number; mtimeMs: number }[] = [];
    for (const path of session.paths) {
      const info = await stat(path);
      result.filesSeen++;
      stats.push({ path, size: info.size, mtimeMs: info.mtimeMs });
      if (result.newestMtimeMs === null || info.mtimeMs > result.newestMtimeMs)
        result.newestMtimeMs = info.mtimeMs;

      const prior = await this.pool.query<{ size_bytes: string; mtime: Date }>(
        "select size_bytes, mtime from ingest_files where path = $1",
        [path],
      );
      const row = prior.rows[0];
      // 1 ms tolerance covers to_timestamp() round-trip loss and no more: a
      // sub-second rewrite of the same size is a real change, not a no-op.
      if (
        row === undefined ||
        Number(row.size_bytes) !== info.size ||
        Math.abs(row.mtime.getTime() - info.mtimeMs) >= 1
      ) {
        changed = true;
        result.filesChanged++;
      }
    }
    if (!changed) return;

    const records: RawRecord[] = [];
    let malformed = 0;
    for (const { path } of stats) {
      const text = await readFile(path, "utf8");
      if (text.trim() === "") {
        // silent-empty is an error smell, not a valid state
        this.log.warn(`empty transcript ${path}`);
        continue;
      }
      const parsed = parseFile(text);
      malformed += countNonEmptyLines(text) - parsed.length;
      records.push(...parsed);
    }

    if (records.length === 0) {
      this.log.warn(`${session.sessionId}: ${malformed} lines, none parseable — skipped`);
      await this.recordWatermarks(stats);
      return;
    }

    // Parent and subagent files interleave in time; sort so session bounds and
    // turn boundaries reflect the real chronology.
    records.sort((a, b) => {
      const ta = a.timestamp !== undefined ? Date.parse(a.timestamp) : 0;
      const tb = b.timestamp !== undefined ? Date.parse(b.timestamp) : 0;
      return (Number.isNaN(ta) ? 0 : ta) - (Number.isNaN(tb) ? 0 : tb);
    });

    const imported = await this.importer.importSession(
      session.projectDir,
      session.sessionId,
      records,
      malformed,
    );
    result.sessionsUpserted++;
    result.malformedLines += imported.malformedLines;
    for (const [type, n] of Object.entries(imported.unrecognized))
      result.unrecognized[type] = (result.unrecognized[type] ?? 0) + n;

    await this.recordWatermarks(stats);
  }

  private async recordWatermarks(
    stats: { path: string; size: number; mtimeMs: number }[],
  ): Promise<void> {
    for (const { path, size, mtimeMs } of stats) {
      await this.pool.query(
        `insert into ingest_files (path, size_bytes, mtime, byte_offset, last_scan_at)
         values ($1, $2, to_timestamp($3/1000.0), $2, now())
         on conflict (path) do update set
           size_bytes = excluded.size_bytes, mtime = excluded.mtime,
           byte_offset = excluded.byte_offset, last_scan_at = excluded.last_scan_at`,
        [path, size, mtimeMs],
      );
    }
  }
}
