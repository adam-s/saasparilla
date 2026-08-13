// The single error envelope (03-api.md §Error envelope). Messages are always
// human-actionable: say what was wrong AND what is valid. INTERNAL never
// leaks a stack trace.
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { MAX_BODY_BYTES } from "./limits.ts";

export type ErrorCode =
  | "VALIDATION"
  | "UNKNOWN_FIELD"
  | "INVALID_METRIC"
  | "INVALID_FILTER"
  | "INVALID_CURSOR"
  | "NOT_FOUND"
  | "PAYLOAD_TOO_LARGE"
  | "RATE_LIMITED"
  | "UNSUPPORTED_MEDIA"
  | "LLM_UNAVAILABLE"
  | "INTERNAL";

const STATUS: Record<ErrorCode, number> = {
  VALIDATION: HttpStatus.BAD_REQUEST,
  UNKNOWN_FIELD: HttpStatus.BAD_REQUEST,
  INVALID_METRIC: HttpStatus.BAD_REQUEST,
  INVALID_FILTER: HttpStatus.BAD_REQUEST,
  INVALID_CURSOR: HttpStatus.BAD_REQUEST,
  NOT_FOUND: HttpStatus.NOT_FOUND,
  PAYLOAD_TOO_LARGE: HttpStatus.PAYLOAD_TOO_LARGE,
  RATE_LIMITED: HttpStatus.TOO_MANY_REQUESTS,
  UNSUPPORTED_MEDIA: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
  LLM_UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
  INTERNAL: HttpStatus.INTERNAL_SERVER_ERROR,
};

export class ApiError extends HttpException {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
    /** Overrides the code's default status. Exactly one caller needs it:
     *  03-api.md gives `/ask` a **422** VALIDATION when the MODEL's query fails
     *  validation — the same code, a different status, because the client's own
     *  request was fine and retrying it verbatim is reasonable. */
    status?: number,
  ) {
    super(
      { error: { code, message, ...(details === undefined ? {} : { details }) } },
      status ?? STATUS[code],
    );
    // HttpException derives `.message` from the response object, and ours nests
    // the message under `error` — so without this every ApiError reports
    // "Api Error" to a log, to a catch block, and to /ask's re-prompt, which
    // feeds the rejection reason back to the model.
    this.message = message;
  }
}

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly log = new Logger("ApiError");

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    if (exception instanceof ApiError) {
      // 03-api.md: a 429 carries Retry-After. The seconds ride in `details` so
      // the guard stays a plain throw and the header lives at the one place
      // that already owns the response.
      const retryAfter = exception.details?.["retryAfterSeconds"];
      if (typeof retryAfter === "number") res.setHeader("Retry-After", String(retryAfter));
      res.status(exception.getStatus()).json(exception.getResponse());
      return;
    }
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      const status = exception.getStatus();
      const message =
        typeof body === "string"
          ? body
          : ((body as { message?: string | string[] }).message ?? exception.message);
      const code: ErrorCode =
        status === HttpStatus.NOT_FOUND
          ? "NOT_FOUND"
          : status === HttpStatus.PAYLOAD_TOO_LARGE
            ? "PAYLOAD_TOO_LARGE"
            : status === HttpStatus.UNSUPPORTED_MEDIA_TYPE
              ? "UNSUPPORTED_MEDIA"
              : status < 500
                ? "VALIDATION"
                : "INTERNAL";
      res
        .status(status)
        .json({ error: { code, message: Array.isArray(message) ? message.join("; ") : message } });
      return;
    }

    // body-parser rejects oversize/malformed bodies before any controller runs
    const parserError = exception as { type?: string; status?: number; message?: string };
    if (parserError.type === "entity.too.large") {
      res.status(HttpStatus.PAYLOAD_TOO_LARGE).json({
        error: {
          code: "PAYLOAD_TOO_LARGE",
          message: `Body exceeds the ${MAX_BODY_BYTES / 1024} KB limit.`,
        },
      });
      return;
    }
    if (parserError.type === "entity.parse.failed") {
      res
        .status(HttpStatus.BAD_REQUEST)
        .json({ error: { code: "VALIDATION", message: "Body must be valid JSON." } });
      return;
    }

    this.log.error(`${req.method} ${req.url}: ${(exception as Error).message}`, (exception as Error).stack);
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      error: { code: "INTERNAL", message: "Internal error. Check the API logs for details." },
    });
  }
}
