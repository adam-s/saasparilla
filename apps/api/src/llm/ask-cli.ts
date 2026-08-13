// `pnpm ask "<question>" [--dry-run]` — one /ask round-trip from the command
// line, §T12.2.
//
// This is how the M8 live smoke is run: the sanctioned live calls are spent
// deliberately, one question at a time, with the audit rows printed afterwards
// so the evidence artifact records what was actually spent rather than what was
// intended. `--dry-run` prints the translation prompt and the schema without
// calling anything — the switch for iterating on wording, which costs nothing.
import { NestFactory } from "@nestjs/core";
import { askQueryPrompt, askSchema } from "core";
import type { Pool } from "pg";
import { AppModule } from "../app.module.ts";
import { todayIn } from "../common/dates.ts";
import { PG_POOL } from "../db.ts";
import { QueryService } from "../query/query.service.ts";
import { AskService, promptCatalog } from "./ask.service.ts";
import { LlmService } from "./llm.service.ts";

const has = (name: string): boolean => process.argv.includes(`--${name}`);

async function main(): Promise<void> {
  const question = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
  if (question === undefined || question.trim() === "")
    throw new Error('usage: pnpm ask "which project cost the most last month?" [--dry-run]');

  // A one-shot CLI must not register the weekly job in Redis and outlive itself.
  process.env["DIGEST_ENABLED"] = "false";
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error", "warn"] });
  try {
    const queries = app.get(QueryService);
    if (has("dry-run")) {
      const catalog = promptCatalog();
      console.log(askQueryPrompt(question, catalog, todayIn(queries.timezone)));
      console.log(`\nSCHEMA\n${JSON.stringify(askSchema(catalog), null, 2)}`);
      console.log("\n— dry run: no model call.");
      return;
    }

    const llm = app.get(LlmService);
    if (!llm.available) {
      console.error(
        `no LLM provider available (resolved '${llm.providerName}'). ` +
          "Set LLM_PROVIDER, or use --dry-run to see the prompt.",
      );
      process.exitCode = 1;
      return;
    }

    const started = Date.now();
    const result = await app.get(AskService).ask(question);
    const elapsed = Date.now() - started;

    console.log(`Q: ${question}\n`);
    console.log(`A: ${result.answer}\n`);
    console.log(`QUERY\n${JSON.stringify(result.query, null, 2)}\n`);
    console.log(`ROWS (${result.rows.length})\n${JSON.stringify(result.rows.slice(0, 10), null, 2)}\n`);

    // The audit rows for THIS round-trip, so the number of live calls spent is
    // observed rather than assumed. `provider` is printed too: a smoke that
    // silently ran against a mock would otherwise read exactly like a live one.
    const pool = app.get<Pool>(PG_POOL);
    const { rows } = await pool.query<Record<string, unknown>>(
      `select prompt_version, provider, model, input_tokens, output_tokens, cost_usd, latency_ms, ok
         from llm_calls where feature = 'ask' order by id desc limit 3`,
    );
    console.log(`AUDIT (newest first, ${elapsed} ms wall clock)`);
    for (const row of rows.reverse()) console.log(`  ${JSON.stringify(row)}`);
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(`ask: ${(error as Error).message}`);
  process.exit(1);
});
