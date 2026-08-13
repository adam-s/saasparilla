// Read-through query cache: an in-process LruTtl (500 entries, 60 s) in front
// of Redis (SETEX 300). Two properties are worth stating out loud:
//
// 1. Invalidation is free. The key carries the ingest watermark version, so a
//    completed scan changes every key at once and stale entries simply age
//    out. The cost is staleness bounded by the scan interval; the benefit is
//    zero invalidation code, which is the part that usually has the bugs.
// 2. Redis is best-effort. A Redis outage degrades to the in-process cache and
//    then to Postgres — it must never turn a working query into a 500.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type Redis from "ioredis";
import { createHash } from "node:crypto";
import { LruTtl } from "core";
import { canonicalJson } from "../common/canonical-json.ts";
import { cacheHits, cacheMisses, queryDuration } from "../common/metrics/registry.ts";
import { REDIS } from "../redis.ts";

const LRU_ENTRIES = 500;
const LRU_TTL_MS = 60_000;
const REDIS_TTL_S = 300;

@Injectable()
export class CacheService {
  private readonly log = new Logger(CacheService.name);
  private readonly lru = new LruTtl<string, string>(LRU_ENTRIES, LRU_TTL_MS);

  /**
   * The dataset this process serves. 03-api.md's key is
   * `q:{watermarkVersion}:{hash}`; the database name is prepended because the
   * watermark alone does not identify the DATA — two API processes sharing a
   * Redis but reading different databases (test vs dev here; blue/green or a
   * restored snapshot in production) collide on identical keys and serve each
   * other's rows. Found by exactly that: a stale test run's tree.
   */
  private readonly namespace: string;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    config: ConfigService,
  ) {
    const url = config.get<string>("DATABASE_URL") ?? "";
    this.namespace = url.slice(url.lastIndexOf("/") + 1).split("?")[0] || "default";
  }

  key(watermarkVersion: number, request: unknown): string {
    const digest = createHash("sha256").update(canonicalJson(request)).digest("hex");
    return `q:${this.namespace}:${watermarkVersion}:${digest}`;
  }

  /**
   * `fresh` skips the read but still writes: a client asking for fresh numbers
   * should not also poison the next caller's hit rate. A skipped read counts as
   * neither hit nor miss — a request that never consulted the cache must not
   * drag the hit ratio down.
   */
  async through<T>(
    key: string,
    fresh: boolean,
    compute: () => Promise<T>,
    route: string,
  ): Promise<T> {
    const done = queryDuration.startTimer();
    if (!fresh) {
      const cached = await this.read(key);
      if (cached !== null) {
        const value = JSON.parse(cached) as T;
        done({ route, outcome: "warm" });
        return value;
      }
    }
    const value = await compute();
    await this.write(key, JSON.stringify(value));
    // `fresh` skipped the read, so it never had a chance to be warm — it is
    // cold by construction and belongs with the other cold observations.
    // A compute() that THROWS records nothing on purpose: the request 500s,
    // which the error-rate budget owns; folding its duration in here would
    // let failures drag a latency percentile the wrong way.
    done({ route, outcome: "cold" });
    return value;
  }

  /**
   * Counters are per TIER, and only for the tiers actually consulted: an LRU
   * hit never touches Redis, so it records no Redis outcome at all. That is
   * what makes `hits{tier="redis"} / (hits+misses){tier="redis"}` mean "of the
   * lookups that reached Redis" instead of a number diluted by local hits.
   */
  private async read(key: string): Promise<string | null> {
    const local = this.lru.get(key);
    if (local !== undefined) {
      cacheHits.inc({ tier: "lru" });
      return local;
    }
    cacheMisses.inc({ tier: "lru" });
    try {
      const remote = await this.redis.get(key);
      if (remote !== null) {
        cacheHits.inc({ tier: "redis" });
        this.lru.set(key, remote); // pull it forward
      } else {
        cacheMisses.inc({ tier: "redis" });
      }
      return remote;
    } catch (e) {
      // A degraded read served no value, so it is a miss — and the log line is
      // what distinguishes "Redis was empty" from "Redis was unreachable".
      cacheMisses.inc({ tier: "redis" });
      this.log.warn(`cache read degraded to Postgres: ${(e as Error).message}`);
      return null;
    }
  }

  private async write(key: string, value: string): Promise<void> {
    this.lru.set(key, value);
    try {
      await this.redis.setex(key, REDIS_TTL_S, value);
    } catch (e) {
      this.log.warn(`cache write skipped: ${(e as Error).message}`);
    }
  }
}
