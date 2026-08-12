// Per-IP rate limiting on our own SlidingWindowCounter. @nestjs/throttler is
// the production answer and would be the right call in a real service — it is
// hand-rolled here because owning the algorithm (and its documented
// over-count bound of one bucket width) is the point of this project.
//
// Opt-in, not global: @UseGuards(RateLimitGuard) marks the endpoints
// 03-api.md lists as rate-limited, so /healthz, /hooks and /perf/budgets are
// visibly outside it rather than silently exempted by a deny-list.
//
// The counters live in RateLimitStore, not in the guard. Nest instantiates a
// class-based enhancer per module that uses it, so guard-held state would give
// a client one full allowance PER MODULE — a 100/min limit that is really
// 300/min. One injected singleton is what makes the limit global.
import {
  type CanActivate,
  type ExecutionContext,
  Global,
  Injectable,
  Module,
  SetMetadata,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { LruTtl, SlidingWindowCounter } from "core";
import { ApiError } from "./errors.ts";
import { rateLimited } from "./metrics/registry.ts";

const WINDOW_MS = 60_000;
const BUCKETS = 60; // 1 s of slop on the window edge — the documented bound
const DEFAULT_LIMIT = 100;
/** Bounded so a scan of spoofed source IPs cannot grow the map without end. */
const MAX_TRACKED_CLIENTS = 10_000;

export const RATE_LIMIT_KEY = "rateLimit";

/** Per-route override, e.g. @RateLimit(10) on POST /ask. */
export const RateLimit = (perMinute: number): MethodDecorator =>
  SetMetadata(RATE_LIMIT_KEY, perMinute);

@Injectable()
export class RateLimitStore {
  /** Mutable so a test can tighten the limit without booting a second app. */
  limit: number;
  private readonly windows = new LruTtl<string, SlidingWindowCounter>(
    MAX_TRACKED_CLIENTS,
    2 * WINDOW_MS,
  );

  constructor(config: ConfigService) {
    this.limit = Number(config.get("RATE_LIMIT_PER_MIN") ?? DEFAULT_LIMIT);
  }

  /** @returns false when this request is over the limit. */
  admit(client: string, limit: number, now: number): boolean {
    // keyed by limit too: /ask's 10/min window is its own, per 03-api.md
    const key = `${limit}:${client}`;
    const window = this.windows.get(key, now) ?? new SlidingWindowCounter(WINDOW_MS, BUCKETS);
    // re-set on every request so the entry's TTL tracks activity: expiring a
    // busy client's counter would hand it a fresh allowance mid-flood, and
    // only genuinely idle clients (> 2 windows) should ever be evicted.
    this.windows.set(key, window, now);
    if (window.count(now) >= limit) return false;
    window.hit(now);
    return true;
  }
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly store: RateLimitStore,
    private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const override = this.reflector.get<number | undefined>(RATE_LIMIT_KEY, context.getHandler());
    const limit = override ?? this.store.limit;
    const request = context.switchToHttp().getRequest<Request>();
    const client = request.ip ?? request.socket.remoteAddress ?? "unknown";

    if (!this.store.admit(client, limit, Date.now())) {
      rateLimited.inc();
      throw new ApiError(
        "RATE_LIMITED",
        `Rate limit of ${limit} requests/minute exceeded. Retry in ${WINDOW_MS / 1000}s.`,
        { retryAfterSeconds: WINDOW_MS / 1000 },
      );
    }
    return true;
  }
}

@Global()
@Module({ providers: [RateLimitStore, RateLimitGuard], exports: [RateLimitStore, RateLimitGuard] })
export class RateLimitModule {}
