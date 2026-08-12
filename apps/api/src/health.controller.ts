// GET /healthz — terminus shape: 200 when pg and redis are both up, 503
// otherwise. Redis being down degrades caching but NOT query correctness;
// we still report it, because a silent cache outage is how p95 mysteriously
// doubles.
import { Controller, Get, Inject } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import {
  HealthCheck,
  HealthCheckService,
  type HealthIndicatorResult,
  HealthIndicatorService,
} from "@nestjs/terminus";
import type Redis from "ioredis";
import type { Pool } from "pg";
import { PG_POOL } from "./db.ts";
import { REDIS } from "./redis.ts";

@ApiTags("ops")
@Controller()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicator: HealthIndicatorService,
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get("healthz")
  @HealthCheck()
  @ApiOperation({ summary: "Liveness/readiness: postgres + redis" })
  async healthz(): Promise<unknown> {
    return this.health.check([
      (): Promise<HealthIndicatorResult> => this.check("postgres", () => this.pool.query("select 1")),
      (): Promise<HealthIndicatorResult> => this.check("redis", () => this.redis.ping()),
    ]);
  }

  private async check(key: string, probe: () => Promise<unknown>): Promise<HealthIndicatorResult> {
    const indicator = this.indicator.check(key);
    try {
      await probe();
      return indicator.up();
    } catch (e) {
      return indicator.down({ message: (e as Error).message });
    }
  }
}
