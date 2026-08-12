// 03-api.md lists UNSUPPORTED_MEDIA among the codes the API returns, and the
// API is JSON-only. Without this guard the code was unreachable: express.json
// silently SKIPS a body whose Content-Type is not JSON, so a text/plain POST
// arrived with no body at all and came back as VALIDATION ("Body must be a
// JSON object") — a misleading answer to a media-type problem.
//
// A MISSING Content-Type still falls through to validation: a bodyless POST is
// a client shape question, not a media-type one, and /hooks must keep its
// "anything that parses is 200" contract.
import { type CanActivate, type ExecutionContext, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { ApiError } from "./errors.ts";

const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const JSON_TYPE = /^application\/([\w.+-]+\+)?json\b/i;

@Injectable()
export class MediaTypeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (!BODY_METHODS.has(request.method)) return true;
    const type = request.headers["content-type"];
    if (type === undefined || JSON_TYPE.test(type)) return true;
    throw new ApiError(
      "UNSUPPORTED_MEDIA",
      `Content-Type '${type.slice(0, 64)}' is not supported. This API accepts application/json only.`,
    );
  }
}
