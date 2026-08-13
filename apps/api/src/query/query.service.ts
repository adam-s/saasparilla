// Executes a validated QueryRequest: resolve the page's keys once, then ask
// each source for that page's numbers and merge them by key. Percentiles and
// focus time are computed in packages/core over raw rows — deliberately not in
// SQL, because those algorithms are the point of this project.
import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Pool } from "pg";
import { coverage, isDescendantPath, LruTtl, percentile, type Interval } from "core";
import { PG_POOL } from "../db.ts";
import { FOCUS_MIN_MS, metricById, type MetricDef, type MetricSource } from "./metrics.catalog.ts";
import { aggregateQuery, focusQuery, keysQuery, rawValuesQuery, type Plan } from "./query.sql.ts";
import { resolveAnalyticsTimezone } from "./timezone.ts";
import { encodeRowKey, decodeRowKey } from "./query.validate.ts";
import type {
  QueryAnnotations,
  QueryRequest,
  QueryResponse,
  QueryRow,
  RowKey,
} from "./query.types.ts";

/** pg returns bigint/numeric as strings to avoid silent precision loss. */
function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function keyOf(key: RowKey): string {
  return JSON.stringify([key.label, key.key, key.bucket]);
}

@Injectable()
export class QueryService {
  /** How long the watermark version is trusted without re-reading it. Read
   * via ConfigService at DI time, NOT process.env at module scope — imports
   * are hoisted, so a module-scope read runs before a test's beforeAll can
   * set the variable, and the knob silently does nothing. */
  private readonly watermark: LruTtl<string, number>;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    config: ConfigService,
  ) {
    this.watermark = new LruTtl(1, Number(config.get("WATERMARK_TTL_MS") ?? 5_000));
  }

  /** The bucketing timezone, echoed in every response (01-domain.md §Time). */
  get timezone(): string {
    return resolveAnalyticsTimezone(process.env);
  }

  /**
   * Cache keys are versioned by this, so a completed scan invalidates all of
   * them at once. Held in-process for a few seconds because it is read on
   * every request, including the ones a cache hit is supposed to answer with
   * zero Postgres traffic; the added staleness is small next to the response
   * cache's own 60 s.
   */
  async watermarkVersion(): Promise<number> {
    const cached = this.watermark.get("v");
    if (cached !== undefined) return cached;
    const res = await this.pool.query<{ version: string }>(
      "select version from ingest_watermark where id = 1",
    );
    const version = toNumber(res.rows[0]?.version) ?? 0;
    this.watermark.set("v", version);
    return version;
  }

  /** The freshness heartbeat, read straight from Postgres — never cached. */
  async ingestStatus(): Promise<{
    lastScanAt: string | null;
    lastDataAt: string | null;
    watermarkVersion: number;
  }> {
    const res = await this.pool.query<{
      last_scan_at: Date | null;
      last_mtime: Date | null;
      version: string;
    }>("select last_scan_at, last_mtime, version from ingest_watermark where id = 1");
    const row = res.rows[0];
    return {
      lastScanAt: row?.last_scan_at?.toISOString() ?? null,
      lastDataAt: row?.last_mtime?.toISOString() ?? null,
      watermarkVersion: toNumber(row?.version) ?? 0,
    };
  }

  async execute(req: QueryRequest, watermarkVersion: number): Promise<QueryResponse> {
    const metrics = req.metrics.map((id) => metricById(id)!);
    const annotations = this.annotate(metrics, watermarkVersion);

    const projectIds = await this.resolveProjects(req);
    if (projectIds !== null && projectIds.length === 0)
      return { rows: [], annotations, nextCursor: null };

    const plan: Plan = {
      req,
      tz: this.timezone,
      projectIds,
      after: req.cursor === null ? null : decodeRowKey(req.cursor),
      through: null,
    };

    const sources = [...new Set(metrics.map((m) => m.source))];
    const keys = await this.pageKeys(sources, plan);
    const hasMore = keys.length > req.limit;
    const page = hasMore ? keys.slice(0, req.limit) : keys;
    if (page.length === 0) return { rows: [], annotations, nextCursor: null };
    plan.through = page[page.length - 1]!;

    // metric id → key → value; assembled into rows in the keys query's order
    const values = new Map<string, Map<string, number | null>>();
    for (const metric of metrics) values.set(metric.id, new Map());

    for (const source of sources) {
      const sqlMetrics = metrics.filter((m) => m.source === source && m.strategy === "sql");
      if (sqlMetrics.length > 0) await this.runAggregates(source, sqlMetrics, plan, values);
    }
    const percentiles = metrics.filter((m) => m.strategy === "quickselect");
    if (percentiles.length > 0) await this.runPercentiles(percentiles, plan, values);
    if (metrics.some((m) => m.strategy === "intervals")) await this.runFocusTime(plan, values);

    const rows: QueryRow[] = page.map((key) => {
      const row: QueryRow = {};
      if (req.groupBy !== null) row.group = key.label;
      if (req.timeDimension.granularity !== null) row.ts = key.bucket;
      for (const metric of metrics) row[metric.id] = values.get(metric.id)!.get(keyOf(key)) ?? null;
      return row;
    });

    return {
      rows,
      annotations,
      nextCursor: hasMore ? encodeRowKey(page[page.length - 1]!) : null,
    };
  }

  private annotate(metrics: MetricDef[], watermarkVersion: number): QueryAnnotations {
    const annotations: QueryAnnotations = {
      timezone: this.timezone,
      watermarkVersion,
    };
    for (const metric of metrics) annotations[metric.id] = { unit: metric.unit, name: metric.name };
    return annotations;
  }

  /**
   * project.path DESCENDANT_OF is resolved against the project list in
   * process (core `isDescendantPath`), not with SQL ltree — a noted divergence
   * from Span, and the reason the segment rule lives in one tested place.
   * @returns null when unrestricted, else the exact set of project ids.
   */
  private async resolveProjects(req: QueryRequest): Promise<string[] | null> {
    const projectFilters = req.filters.filter((f) => f.field.startsWith("project."));
    if (projectFilters.length === 0) return null;

    let allowed: Set<string> | null = null;
    const intersect = (ids: string[]): void => {
      allowed = allowed === null ? new Set(ids) : new Set(ids.filter((id) => allowed!.has(id)));
    };

    const all = await this.pool.query<{ id: string; path: string }>("select id, path from projects");
    for (const filter of projectFilters) {
      const wanted = Array.isArray(filter.value) ? filter.value : [filter.value];
      if (filter.field === "project.id") {
        intersect(wanted);
      } else if (filter.op === "DESCENDANT_OF") {
        intersect(
          all.rows.filter((r) => wanted.some((w) => isDescendantPath(r.path, w))).map((r) => r.id),
        );
      } else {
        intersect(all.rows.filter((r) => wanted.includes(r.path)).map((r) => r.id));
      }
    }
    return [...(allowed ?? new Set<string>())];
  }

  private async pageKeys(sources: MetricSource[], plan: Plan): Promise<RowKey[]> {
    const sql = keysQuery(sources, plan);
    const res = await this.pool.query<{ grp_label: string; grp_key: string; bucket: string }>(
      sql.text,
      sql.params,
    );
    return res.rows.map((r) => ({ label: r.grp_label, key: r.grp_key, bucket: r.bucket }));
  }

  private async runAggregates(
    source: MetricSource,
    metrics: MetricDef[],
    plan: Plan,
    values: Map<string, Map<string, number | null>>,
  ): Promise<void> {
    const sql = aggregateQuery(source, metrics, plan);
    const res = await this.pool.query<Record<string, unknown>>(sql.text, sql.params);
    for (const row of res.rows) {
      const key = keyOf({
        label: row["grp_label"] as string,
        key: row["grp_key"] as string,
        bucket: row["bucket"] as string,
      });
      metrics.forEach((metric, i) => values.get(metric.id)!.set(key, toNumber(row[`m${i}`])));
    }
  }

  private async runPercentiles(
    metrics: MetricDef[],
    plan: Plan,
    values: Map<string, Map<string, number | null>>,
  ): Promise<void> {
    const sql = rawValuesQuery(metrics, plan);
    const res = await this.pool.query<Record<string, unknown>>(sql.text, sql.params);
    // key → per-metric sample arrays, filled in one pass over the raw rows
    const samples = new Map<string, number[][]>();
    for (const row of res.rows) {
      const key = keyOf({
        label: row["grp_label"] as string,
        key: row["grp_key"] as string,
        bucket: row["bucket"] as string,
      });
      let perMetric = samples.get(key);
      if (perMetric === undefined) {
        perMetric = metrics.map(() => []);
        samples.set(key, perMetric);
      }
      metrics.forEach((_, i) => {
        const value = toNumber(row[`v${i}`]);
        if (value !== null) perMetric[i]!.push(value);
      });
    }
    for (const [key, perMetric] of samples) {
      metrics.forEach((metric, i) => {
        const xs = perMetric[i]!;
        values.get(metric.id)!.set(key, xs.length === 0 ? null : percentile(xs, metric.percentile!));
      });
    }
  }

  /**
   * focus.time: each call covers [start, start + max(duration, 30s)]; the
   * intervals are merged per group-day (01-domain.md) and the day coverages
   * are then summed into the requested bucket, so a week's focus time is the
   * sum of its days' merged coverage rather than one merge across the week.
   *
   * Sub-day buckets additionally CLIP each interval to its own bucket. A call
   * belongs to the bucket it started in, which is harmless while a bucket is a
   * day or longer, but an hour bucket would otherwise report more than 60
   * minutes of focus in an hour (a 10:55 call running 20 minutes). The tail
   * past the bucket edge is dropped rather than moved: it belongs to an hour
   * that may not be in this page's key set at all.
   */
  private async runFocusTime(
    plan: Plan,
    values: Map<string, Map<string, number | null>>,
  ): Promise<void> {
    const sql = focusQuery(plan);
    const res = await this.pool.query<{
      grp_label: string;
      grp_key: string;
      bucket: string;
      day: string;
      start_ms: string;
      duration_ms: number | null;
      bucket_end_ms: string | null;
    }>(sql.text, sql.params);

    const clipToBucket = plan.req.timeDimension.granularity === "hour";
    const byKey = new Map<string, Map<string, Interval[]>>();
    for (const row of res.rows) {
      const key = keyOf({ label: row.grp_label, key: row.grp_key, bucket: row.bucket });
      let days = byKey.get(key);
      if (days === undefined) {
        days = new Map();
        byKey.set(key, days);
      }
      const start = toNumber(row.start_ms) ?? 0;
      const span = Math.max(toNumber(row.duration_ms) ?? 0, FOCUS_MIN_MS);
      let end = start + span;
      if (clipToBucket) {
        const bucketEnd = toNumber(row.bucket_end_ms);
        if (bucketEnd !== null) end = Math.min(end, bucketEnd);
      }
      const list = days.get(row.day);
      if (list === undefined) days.set(row.day, [[start, end]]);
      else list.push([start, end]);
    }

    const target = values.get("focus.time")!;
    for (const [key, days] of byKey) {
      let totalMs = 0;
      for (const intervals of days.values()) totalMs += coverage(intervals);
      target.set(key, totalMs / 1000);
    }
  }
}
