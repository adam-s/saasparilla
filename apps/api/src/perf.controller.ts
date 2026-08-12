// GET /perf/budgets — serves perf/budgets.json so the obs-admin Budgets board
// and the verifier scripts read the same numbers the repo commits. A missing
// or invalid file is a build error, so it surfaces loudly as 500 INTERNAL
// rather than as an empty board nobody notices.
import { Controller, Get, Logger } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ApiError } from "./common/errors.ts";

/**
 * Walk up from the working directory looking for perf/budgets.json — the API
 * starts from `apps/api` in dev and from an image root in a container, so a
 * fixed relative depth would be right in exactly one of them.
 * `PERF_BUDGETS_PATH` wins when the file lives outside the tree entirely.
 */
export function findBudgetsFile(startDir: string = process.cwd()): string {
  const override = process.env["PERF_BUDGETS_PATH"];
  if (override !== undefined && override !== "") return override;
  let dir = startDir;
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, "perf", "budgets.json");
    try {
      readFileSync(candidate);
      return candidate;
    } catch {
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error("perf/budgets.json not found above " + startDir);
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
