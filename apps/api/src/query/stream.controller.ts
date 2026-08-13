// GET /stream — SSE invalidation-push (DECISIONS.md `SSE live plane`).
//
// The frame is a watermark version, nothing else. The dashboard hears it and
// refetches through /query and friends, so the live plane can never disagree
// with the request plane about what the data says — it only says WHEN to ask
// again. Events reach a client within STREAM_POLL_MS of the version stepping;
// end-to-end freshness is still bounded by what steps the version (the ingest
// sweep — see 00-product.md Q12 and the decision entry).
//
// Deliberately rate-LIMITED, not exempt: one connection is one request against
// the per-IP window, and EventSource's ~3s retry cadence stays far under it.
// Exempting it would require a row in 03-api.md's endpoint index, which is
// frozen. @ApiExcludeController for the same reason as /mcp: this is not a
// JSON endpoint, and the OpenAPI document stays aligned with the documented
// REST plane.
//
// Two connection-lifetime concerns, both explicit:
//   cap    SSE_MAX_CLIENTS (default 32) — long-lived responses hold sockets
//          and pool attention; past the cap new clients get 503 and the
//          browser retries, rather than the API accreting silent load.
//   keep   a named `hb` frame every 15s, because idle proxies reap
//          silent connections and a watermark can legitimately not step for
//          hours on a quiet afternoon.
import { Controller, Sse, UseGuards } from "@nestjs/common";
import type { MessageEvent as SseFrame } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiExcludeController } from "@nestjs/swagger";
import { concat, defer, distinctUntilChanged, filter, finalize, from, map, merge, Observable, timer } from "rxjs";
import { ApiError } from "../common/errors.ts";
import { RateLimitGuard } from "../common/rate-limit.guard.ts";
import { StreamService } from "./stream.service.ts";

const HEARTBEAT_MS = 15_000;

@ApiExcludeController()
@UseGuards(RateLimitGuard)
@Controller()
export class StreamController {
  private clients = 0;
  private readonly maxClients: number;
  private readonly stream: StreamService;

  constructor(stream: StreamService, config: ConfigService) {
    this.stream = stream;
    this.maxClients = Number(config.get("SSE_MAX_CLIENTS") ?? 32);
  }

  @Sse("stream")
  subscribe(): Observable<SseFrame> {
    if (this.clients >= this.maxClients) {
      // ApiError, not a bare Nest exception: ApiErrorFilter owns the envelope
      // and rewrites anything it does not recognise to INTERNAL. Reusing
      // LLM_UNAVAILABLE's 503 with an explicit status keeps the code inside
      // 03-api.md's frozen ErrorCode union rather than inventing a twelfth.
      throw new ApiError(
        "INTERNAL",
        `stream at capacity (${this.maxClients} clients)`,
        { maxClients: this.maxClients },
        503,
      );
    }
    // defer(): count at SUBSCRIBE time, not at route-handler time — Nest
    // subscribes after the guard chain, and a thrown 503 above never
    // increments what finalize() would then decrement.
    return defer(() => {
      this.clients += 1;
      const versions = concat(
        // Late joiners get the current version immediately rather than
        // waiting for the next change — which may be hours away. The shared
        // pipe dedups per-poll; this dedup is per-subscriber, for the case
        // where the initial read races the first shared emission.
        from(this.stream.version()).pipe(filter((v): v is number => v !== null)),
        this.stream.changes$,
      ).pipe(
        // THE client guarantee: one frame per CHANGE, never per poll. Without
        // it every dashboard refetches every STREAM_POLL_MS forever. Pinned by
        // stream.e2e "stays silent while the version does not change".
        distinctUntilChanged(),
        map((v): SseFrame => ({ data: { watermarkVersion: v } })),
      );
      const heartbeat = timer(HEARTBEAT_MS, HEARTBEAT_MS).pipe(
        map((): SseFrame => ({ type: "hb", data: "" })),
      );
      return merge(versions, heartbeat);
    }).pipe(
      finalize(() => {
        this.clients -= 1;
      }),
    );
  }
}
