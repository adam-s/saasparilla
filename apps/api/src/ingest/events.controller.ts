// POST /events (generic, idempotent) and POST /hooks (raw Claude Code hook
// intake). /hooks answers 200 {} for anything that parses as JSON — never a
// 5xx for a weird-but-JSON payload — and its body must never contain fields
// that could steer the Claude Code session that sent it.
import { Body, Controller, HttpCode, Logger, Post, UseGuards } from "@nestjs/common";
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { ApiError } from "../common/errors.ts";
import { RateLimitGuard } from "../common/rate-limit.guard.ts";
import { EventsService } from "./events.service.ts";
import { parseTimestamp, type HookPayload } from "./hook-reduce.ts";

const ALLOWED_EVENT_FIELDS = new Set(["insertId", "type", "occurredAt", "payload"]);

@ApiTags("ingest")
@Controller()
export class EventsController {
  private readonly log = new Logger(EventsController.name);
  /** 03-api.md: unrecognized hook bodies are counted, not rejected. */
  static hooksUnrecognizedTotal = 0;

  constructor(private readonly events: EventsService) {}

  // Guarded per method, not per controller: /hooks must never 429 — a rejected
  // hook is a lost live event, and its Claude Code caller cannot retry.
  @UseGuards(RateLimitGuard)
  @Post("events")
  @HttpCode(202)
  @ApiOperation({ summary: "Generic event intake, idempotent on insertId" })
  @ApiResponse({ status: 202, description: '{ "deduped": boolean }' })
  async postEvent(@Body() body: Record<string, unknown>): Promise<{ deduped: boolean }> {
    if (typeof body !== "object" || body === null || Array.isArray(body))
      throw new ApiError("VALIDATION", "Body must be a JSON object.");

    for (const key of Object.keys(body)) {
      if (!ALLOWED_EVENT_FIELDS.has(key))
        throw new ApiError(
          "UNKNOWN_FIELD",
          `Unknown field '${key}'. Valid fields: ${[...ALLOWED_EVENT_FIELDS].join(", ")}.`,
          { field: key },
        );
    }

    const insertId = body["insertId"];
    const type = body["type"];
    const occurredAt = body["occurredAt"];
    const payload = body["payload"];

    if (typeof insertId !== "string" || insertId === "")
      throw new ApiError("VALIDATION", "insertId is required and must be a non-empty string.", {
        field: "insertId",
      });
    if (typeof type !== "string" || type === "")
      throw new ApiError("VALIDATION", "type is required and must be a non-empty string.", {
        field: "type",
      });
    // parseTimestamp, not Date.parse: the same ISO-8601 grammar the hook
    // reducers enforce on both sides (hook-reduce.ts / reduce.py). Date.parse
    // accepted `2026/08/12` — which both reducers deliberately reject — and read
    // a zone-less string as the SERVER's local time while Python read it as UTC,
    // the four-hour divergence M6 fixed for the reduce pair and left on this,
    // the public door. The error message already promised ISO-8601; now it is
    // true.
    const occurredAtMs = parseTimestamp(occurredAt);
    if (Number.isNaN(occurredAtMs))
      throw new ApiError(
        "VALIDATION",
        "occurredAt is required and must be an ISO-8601 timestamp, e.g. 2026-08-12T17:00:00Z. " +
          "A timestamp with no zone designator is read as UTC.",
        { field: "occurredAt" },
      );
    if (typeof payload !== "object" || payload === null || Array.isArray(payload))
      throw new ApiError("VALIDATION", "payload is required and must be a JSON object.", {
        field: "payload",
      });

    const deduped = await this.events.ingest({
      insertId,
      type,
      occurredAt: new Date(occurredAtMs).toISOString(),
      payload: payload as Record<string, unknown>,
    });
    return { deduped };
  }

  @Post("hooks")
  @HttpCode(200)
  @ApiOperation({ summary: "Claude Code hook intake (bodies stripped before storage)" })
  @ApiBody({ description: "Raw Claude Code hook JSON, any event type" })
  @ApiResponse({ status: 200, description: "Always {} — the response must not steer the session" })
  async postHook(@Body() body: HookPayload): Promise<Record<string, never>> {
    // 200 {} for ANYTHING that parsed as JSON — including arrays, unknown
    // shapes, and bodies that fail to store. A hook response can steer the
    // Claude Code session that sent it, so ours stays empty and never errors:
    // every fact a hook carries is re-derivable from the next transcript scan.
    try {
      const result = await this.events.ingestHook(body);
      if (!result.recognized) EventsController.hooksUnrecognizedTotal++;
    } catch (e) {
      EventsController.hooksUnrecognizedTotal++;
      this.log.warn(`hook dropped: ${(e as Error).message}`);
    }
    return {};
  }
}
