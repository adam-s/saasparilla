// Transcript scan (02-data-plane.md §Transcript scan behavior). Walks
// CLAUDE_PROJECTS_DIR for *.jsonl, skips files whose (size, mtime) match the
// stored watermark, and re-imports changed files. Re-imports the WHOLE
// session even though a watermark exists: the offset is what makes the scan
// cheap to *decide*, re-assembly is what makes it correct. Deleted
// transcripts keep their Postgres rows — the scan never deletes.
import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { Injectable, Logger } from "@nestjs/common";
import type { Pool } from "pg";
import { countNonEmptyLines, parseFile } from "core";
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

  async sweep(rootDir: string = defaultProjectsDir()): Promise<SweepResult> {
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
      const dirPath = join(rootDir, projectDir);
      let files: string[];
      try {
        files = (await readdir(dirPath)).filter((f) => f.endsWith(".jsonl"));
      } catch (e) {
        result.errors.push(`cannot read ${dirPath}: ${(e as Error).message}`);
        continue;
      }
      for (const file of files) {
        const path = join(dirPath, file);
        try {
          await this.scanFile(path, projectDir, file, result);
        } catch (e) {
          result.errors.push(`${path}: ${(e as Error).message}`);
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
    return result;
  }

  private async scanFile(
    path: string,
    projectDir: string,
    fileName: string,
    result: SweepResult,
  ): Promise<void> {
    const info = await stat(path);
    result.filesSeen++;
    const mtimeMs = info.mtimeMs;
    if (result.newestMtimeMs === null || mtimeMs > result.newestMtimeMs)
      result.newestMtimeMs = mtimeMs;

    const prior = await this.pool.query<{ size_bytes: string; mtime: Date; byte_offset: string }>(
      "select size_bytes, mtime, byte_offset from ingest_files where path = $1",
      [path],
    );
    const row = prior.rows[0];
    if (
      row !== undefined &&
      Number(row.size_bytes) === info.size &&
      Math.abs(row.mtime.getTime() - mtimeMs) < 1000
    ) {
      return; // unchanged
    }
    result.filesChanged++;

    const text = await readFile(path, "utf8");
    if (text.trim() === "") {
      // silent-empty is an error smell, not a valid state
      this.log.warn(`empty transcript ${path} — skipped`);
      await this.recordWatermark(path, info.size, mtimeMs, 0);
      return;
    }

    const records = parseFile(text);
    const malformed = countNonEmptyLines(text) - records.length;
    if (records.length === 0) {
      this.log.warn(`${path}: ${malformed} lines, none parseable — skipped`);
      await this.recordWatermark(path, info.size, mtimeMs, 0);
      return;
    }

    const imported = await this.importer.importSession(
      projectDir,
      basename(fileName, ".jsonl"),
      records,
      malformed,
    );
    result.sessionsUpserted++;
    result.malformedLines += imported.malformedLines;
    for (const [type, n] of Object.entries(imported.unrecognized))
      result.unrecognized[type] = (result.unrecognized[type] ?? 0) + n;

    // byte_offset is stored for the shrink check; re-import always re-reads
    // the whole file, so the offset is a change signal, not a resume point.
    await this.recordWatermark(path, info.size, mtimeMs, info.size);
  }

  private async recordWatermark(
    path: string,
    size: number,
    mtimeMs: number,
    offset: number,
  ): Promise<void> {
    await this.pool.query(
      `insert into ingest_files (path, size_bytes, mtime, byte_offset, last_scan_at)
       values ($1, $2, to_timestamp($3/1000.0), $4, now())
       on conflict (path) do update set
         size_bytes = excluded.size_bytes, mtime = excluded.mtime,
         byte_offset = excluded.byte_offset, last_scan_at = excluded.last_scan_at`,
      [path, size, mtimeMs, offset],
    );
  }
}
