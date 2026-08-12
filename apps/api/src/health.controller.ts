import { Controller, Get } from "@nestjs/common";

// M0 hello shape; replaced by @nestjs/terminus (pg + redis indicators) in M2+.
@Controller()
export class HealthController {
  @Get("healthz")
  healthz(): { ok: boolean } {
    return { ok: true };
  }
}
