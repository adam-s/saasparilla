// POST /events (generic, idempotent) and POST /hooks (raw Claude Code hook
// intake). /hooks answers 200 {} for anything that parses as JSON — never a
// 5xx for a weird-but-JSON payload — and its body must never contain fields
// that could steer the Claude Code session that sent it.
import { Body, Controller, HttpCode, Post, Req } from "@nestjs/common";
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { ApiError } from "../common/errors.ts";
import { EventsService } from "./events.service.ts";
import type { HookPayload } from "./hook-reduce.ts";

const MAX_BODY_BYTES = 64 * 1024;

const ALLOWED_EVENT_FIELDS = new Set(["insertId", "type", "occurredAt", "payload"]);

@ApiTags("ingest")
@Controller()
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Post("events")
  @HttpCode(202)
  @ApiOperation({ summary: "Generic event intake, idempotent on insertId" })
  @ApiResponse({ status: 202, description: '{ "deduped": boolean }' })
  async postEvent(
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
  ): Promise<{ deduped: boolean }> {
    this.assertSize(req);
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
    if (typeof occurredAt !== "string" || Number.isNaN(Date.parse(occurredAt)))
      throw new ApiError(
        "VALIDATION",
        "occurredAt is required and must be an ISO-8601 timestamp, e.g. 2026-08-12T17:00:00Z.",
        { field: "occurredAt" },
      );
    if (typeof payload !== "object" || payload === null || Array.isArray(payload))
      throw new ApiError("VALIDATION", "payload is required and must be a JSON object.", {
        field: "payload",
      });

    const deduped = await this.events.ingest({
      insertId,
      type,
      occurredAt: new Date(occurredAt).toISOString(),
      payload: payload as Record<string, unknown>,
    });
    return { deduped };
  }

  @Post("hooks")
  @HttpCode(200)
  @ApiOperation({ summary: "Claude Code hook intake (bodies stripped before storage)" })
  @ApiBody({ description: "Raw Claude Code hook JSON, any event type" })
  @ApiResponse({ status: 200, description: "Always {} — the response must not steer the session" })
  async postHook(@Body() body: HookPayload, @Req() req: Request): Promise<Record<string, never>> {
    this.assertSize(req);
    if (typeof body !== "object" || body === null || Array.isArray(body))
      throw new ApiError("VALIDATION", "Hook body must be a JSON object.");
    // never 5xx on a weird-but-JSON payload: count it and answer 200 {}
    await this.events.ingestHook(body);
    return {};
  }

  private assertSize(req: Request): void {
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > MAX_BODY_BYTES)
      throw new ApiError(
        "PAYLOAD_TOO_LARGE",
        `Body exceeds the ${MAX_BODY_BYTES / 1024} KB limit.`,
      );
  }
}
