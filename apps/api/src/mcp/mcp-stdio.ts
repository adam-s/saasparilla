// `pnpm mcp` — the stdio MCP transport, §T12.3.
//
// This is the entry point a local client registers (Claude Code:
// `claude mcp add saasparilla -- pnpm --filter api mcp`), which closes the
// loop the product is about: the tool being measured can query its own usage.
//
// It boots the Nest application CONTEXT, not an HTTP server: the tools call
// controller methods directly, so nothing here needs a port — and a stdio
// server that silently bound one would collide with the dev API.
//
// stdout belongs to the protocol. Nest's logger writes there by default, so a
// single stray line would corrupt the JSON-RPC stream; every log below is
// pinned to stderr, and the logger is silenced to errors and warnings.
//
// For the same reason `pnpm mcp` does NOT run `nest build` first, unlike
// `pnpm digest` and `pnpm ask`: the compiler prints to stdout, and a client
// spawning this command would read that as its first protocol frame. Build
// first (`pnpm --filter api build`) — the script runs `dist/`.
import { NestFactory } from "@nestjs/core";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AppModule } from "../app.module.ts";
import { MCP_SERVER_NAME, McpService } from "./mcp.service.ts";

async function main(): Promise<void> {
  // No ingest sweep, no weekly digest scheduler: a client that starts this
  // server ten times a day must not register ten schedulers in Redis.
  process.env["INGEST_ENABLED"] = "false";
  process.env["DIGEST_ENABLED"] = "false";

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ["error", "warn"],
  });
  const mcp = app.get(McpService);
  const server = mcp.createServer();

  // Nest's shutdown hooks are not enough here: the transport closing IS the
  // client disconnecting, and the process must then let go of Postgres and
  // Redis or a client that restarts often leaves connections behind.
  const shutdown = async (): Promise<void> => {
    await server.close().catch(() => undefined);
    await app.close().catch(() => undefined);
  };
  process.on("SIGINT", () => void shutdown().then(() => process.exit(0)));
  process.on("SIGTERM", () => void shutdown().then(() => process.exit(0)));

  await server.connect(new StdioServerTransport());
  // The timezone is in the banner because it silently changes every answer: a
  // stdio server started in a local shell buckets July differently from an API
  // started with TZ=UTC, at the same watermark, and nothing else on this
  // transport would say so.
  console.error(
    `${MCP_SERVER_NAME} MCP server on stdio — bucketing in ${mcp.timezone} — ` +
      `${mcp.listTools().length} tools: ` +
      mcp
        .listTools()
        .map((tool) => tool.name)
        .join(", "),
  );
}

main().catch((error: unknown) => {
  console.error(`mcp: ${(error as Error).message}`);
  process.exit(1);
});
