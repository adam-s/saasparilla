// Per-IP rate limiting on our own SlidingWindowCounter. @nestjs/throttler is
// the production answer and would be the right call in a real service — it is
// hand-rolled here because owning the algorithm (and its documented
// over-count bound of one bucket width) is the point of this project.
//
// Opt-in, not global: @UseGuards(RateLimitGuard) marks the endpoints
// 03-api.md lists as rate-limited, so /healthz, /hooks and /perf/budgets are
// visibly outside it rather than silently exempted by a deny-list.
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
export class RateLimitGuard implements CanActivate {
  /** Mutable so a test can tighten the limit without booting a second app. */
  limit: number;
  private readonly windows = new LruTtl<string, SlidingWindowCounter>(
    MAX_TRACKED_CLIENTS,
    2 * WINDOW_MS,
  );

  constructor(
    private readonly config: ConfigService,
    private readonly reflector: Reflector,
  ) {
    this.limit = Number(this.config.get("RATE_LIMIT_PER_MIN") ?? DEFAULT_LIMIT);
  }

  canActivate(context: ExecutionContext): boolean {
    const override = this.reflector.get<number | undefined>(
      RATE_LIMIT_KEY,
      context.getHandler(),
    );
    const limit = override ?? this.limit;
    const request = context.switchToHttp().getRequest<Request>();
    const client = request.ip ?? request.socket.remoteAddress ?? "unknown";
    // keyed by limit too: /ask's 10/min window is its own, per 03-api.md
    const key = `${limit}:${client}`;

    const now = Date.now();
    const window = this.windows.get(key, now) ?? new SlidingWindowCounter(WINDOW_MS, BUCKETS);
    // re-set on every request so the entry's TTL tracks activity: expiring a
    // busy client's counter would hand it a fresh allowance mid-flood, and
    // only genuinely idle clients (> 2 windows) should ever be evicted.
    this.windows.set(key, window, now);
    if (window.count(now) >= limit)
      throw new ApiError(
        "RATE_LIMITED",
        `Rate limit of ${limit} requests/minute exceeded. Retry in ${WINDOW_MS / 1000}s.`,
        { retryAfterSeconds: WINDOW_MS / 1000 },
      );
    window.hit(now);
    return true;
  }
}

@Global()
@Module({ providers: [RateLimitGuard], exports: [RateLimitGuard] })
export class RateLimitModule {}
