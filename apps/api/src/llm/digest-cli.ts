// `pnpm digest [--week YYYY-MM-DD] [--dry-run]` — regenerate a week's digest
// from the command line, §T12.1.
//
// It boots the real Nest application context rather than hand-assembling the
// services: the digest reads through QueryService, which needs the pool, the
// cache and the config wired exactly as the server wires them. A second
// assembly here is a second thing to keep in sync — and the numbers it
// produced would be nobody's numbers.
//
// `--dry-run` prints the aggregates and the prompt WITHOUT calling a model.
// That is the switch to reach for while iterating on wording: the input and
// the wording are separable failures, and only one of them costs a call.
import { NestFactory } from "@nestjs/core";
import { digestPrompt } from "core";
import { AppModule } from "../app.module.ts";
import { DigestService } from "./digest.service.ts";
import { LlmService } from "./llm.service.ts";

const arg = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
};
const has = (name: string): boolean => process.argv.includes(`--${name}`);

async function main(): Promise<void> {
  const week = arg("week");
  if (week !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(week))
    throw new Error(`--week takes YYYY-MM-DD, got '${week}'`);
  // The service asks for the week BEFORE the date it is given, so to target a
  // specific week we hand it a day inside the following one.
  const now = week === undefined ? new Date() : new Date(`${week}T00:00:00Z`);
  if (week !== undefined) now.setUTCDate(now.getUTCDate() + 7);

  // The scheduler must not register while a one-shot CLI runs, or a stray
  // weekly job outlives the process in Redis.
  process.env["DIGEST_ENABLED"] = "false";
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error", "warn"] });
  try {
    const digests = app.get(DigestService);
    const llm = app.get(LlmService);

    if (has("dry-run")) {
      const input = await digests.gather(now);
      console.log(digestPrompt(input));
      console.log(`\n— dry run: no model call. Week ${input.weekStart} … ${input.weekEnd}.`);
      return;
    }
    if (!llm.available) {
      console.error(
        `no LLM provider available (resolved '${llm.providerName}'). ` +
          "Set LLM_PROVIDER, or use --dry-run to see the prompt.",
      );
      process.exitCode = 1;
      return;
    }
    const result = await digests.generate(now);
    console.log(`digest written for week ${result.weekStart}:\n`);
    console.log(result.bodyMd);
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(`digest: ${(error as Error).message}`);
  process.exit(1);
});
