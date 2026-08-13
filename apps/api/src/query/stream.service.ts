// The live plane's source of truth is the SAME watermark the /query cache
// keys on: when `ingest_watermark.version` steps, every cached answer is
// already invalid, so "push the new version" and "your queries are stale" are
// one fact. Nothing here computes data — this is invalidation-push, not
// data-push. Clients hear a version and refetch through the endpoints (and
// caches) that already exist.
//
// The poll is SHARED. One timer, one one-row SELECT per interval, however many
// dashboards are connected — share({ resetOnRefCountZero: true }) starts the
// timer with the first subscriber and stops it with the last, so an idle API
// adds zero Postgres traffic. A per-client poll would multiply a cheap query
// by every open tab.
import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Pool } from "pg";
import { distinctUntilChanged, filter, Observable, share, switchMap, timer } from "rxjs";
import { PG_POOL } from "../db.ts";

@Injectable()
export class StreamService {
  /** Watermark versions, emitted once per CHANGE (never per poll). */
  readonly changes$: Observable<number>;

  private readonly pool: Pool;

  constructor(@Inject(PG_POOL) pool: Pool, config: ConfigService) {
    this.pool = pool;
    // Read via ConfigService at DI time, not process.env at module scope —
    // the same hoisting trap query.service.ts documents on its TTL knob.
    const everyMs = Number(config.get("STREAM_POLL_MS") ?? 2_000);
    this.changes$ = timer(0, everyMs).pipe(
      switchMap(() => this.version()),
      // A missed poll (pg restart, transient error) reads null: skip it
      // rather than tearing down every connected client's stream.
      filter((v): v is number => v !== null),
      // Dedup here is an OPTIMISATION, not the client guarantee: it collapses
      // repeat polls once for all subscribers instead of once per subscriber.
      // The guarantee lives on the controller's own distinctUntilChanged,
      // which is what stream.e2e's silence test actually pins — removing this
      // line leaves that test green, so do not read it as the safety net.
      distinctUntilChanged(),
      share({ resetOnRefCountZero: true }),
    );
  }

  /** Uncached read — the poller IS the cache, at STREAM_POLL_MS granularity. */
  async version(): Promise<number | null> {
    try {
      const res = await this.pool.query<{ version: string }>(
        "select version from ingest_watermark where id = 1",
      );
      const n = Number(res.rows[0]?.version);
      return Number.isFinite(n) ? n : null;
    } catch {
      return null;
    }
  }
}
