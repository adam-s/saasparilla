// GET /perf/budgets — serves perf/budgets.json so the obs-admin Budgets board
// and the verifier scripts read the same numbers the repo commits. A missing
// or invalid file is a build error, so it surfaces loudly as 500 INTERNAL
// rather than as an empty board nobody notices.
import { Controller, Get, Logger } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ApiError } from "./common/errors.ts";
import { findUpOrThrow } from "./common/find-up.ts";

/**
 * `PERF_BUDGETS_PATH` wins when the file lives outside the tree entirely;
 * otherwise the file is found by walking up (see find-up.ts for why).
 */
export function findBudgetsFile(startDir: string = process.cwd()): string {
  const override = process.env["PERF_BUDGETS_PATH"];
  if (override !== undefined && override !== "") return override;
  return findUpOrThrow(join("perf", "budgets.json"), startDir);
}

@ApiTags("ops")
@Controller("perf")
export class PerfController {
  private readonly log = new Logger(PerfController.name);

  @Get("budgets")
  @ApiOperation({ summary: "Performance budgets from perf/budgets.json" })
  budgets(): Record<string, unknown> {
    // Re-read per request: the file is tiny, and an edit during a tuning
    // session shows up without a restart.
    try {
      const path = findBudgetsFile();
      const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        throw new Error("budgets.json must contain a JSON object");
      return { ...(parsed as Record<string, unknown>), loadedAt: new Date().toISOString() };
    } catch (e) {
      this.log.error(`perf/budgets.json unreadable: ${(e as Error).message}`);
      throw new ApiError(
        "INTERNAL",
        "perf/budgets.json is missing or invalid — that is a build error. Check the API logs.",
      );
    }
  }
}
