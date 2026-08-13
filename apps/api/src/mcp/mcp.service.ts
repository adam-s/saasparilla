// Builds the MCP server that both transports share (§T12.3).
//
// The low-level `Server` rather than `McpServer`: the high-level helper wants
// tool inputs as Zod shapes, and re-declaring `/query`'s body in Zod would be a
// THIRD description of a contract that already has two (the validator and the
// published JSON Schema). `setRequestHandler` takes the JSON Schema we already
// build from the catalog, so MCP publishes the same shape Swagger does.
import { InjectQueue } from "@nestjs/bullmq";
import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import type { Queue } from "bullmq";
import { LlmController } from "../llm/llm.controller.ts";
import { LlmService } from "../llm/llm.service.ts";
import { QueryController } from "../query/query.controller.ts";
import { QueryService } from "../query/query.service.ts";
import { DIGEST_QUEUE } from "../queues.ts";
import { SessionsController } from "../sessions/sessions.controller.ts";
import { buildTools, type McpTool } from "./mcp.tools.ts";

export const MCP_SERVER_NAME = "saasparilla";
export const MCP_SERVER_VERSION = "0.1.0";

@Injectable()
export class McpService implements OnModuleInit {
  private readonly log = new Logger(McpService.name);
  private tools: McpTool[] = [];

  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly llm: LlmService,
    private readonly queryService: QueryService,
    @InjectQueue(DIGEST_QUEUE) private readonly digestQueue: Queue,
  ) {}

  /** The timezone this process buckets in — the same value every `/query`
   *  response echoes. Public so the stdio banner can print it. */
  get timezone(): string {
    return this.queryService.timezone;
  }

  onModuleInit(): void {
    // Controllers, not services. Nest cannot inject a controller (modules do
    // not export them), so they are resolved from the container — and that is
    // the point: `query_metrics` must run the SAME method the HTTP route runs,
    // validation and cache included, or "identical results to REST" is a claim
    // rather than a fact.
    this.tools = buildTools({
      queries: this.moduleRef.get(QueryController, { strict: false }),
      sessions: this.moduleRef.get(SessionsController, { strict: false }),
      llmController: this.moduleRef.get(LlmController, { strict: false }),
      llm: this.llm,
      digestQueue: this.digestQueue,
      timezone: this.queryService.timezone,
    });
  }

  /** The tools as listed over the wire. Public so a verifier can compare the
   *  advertised list against this one without opening a transport. */
  listTools(): McpTool[] {
    return this.tools;
  }

  /**
   * A fresh `Server` per caller.
   *
   * Not a shared singleton: an MCP Server owns one transport, and the
   * streamable-HTTP plane is stateless (one transport per request), so a shared
   * instance would have its transport swapped out from under an in-flight call.
   * The tools it serves are shared; only the protocol object is per-connection.
   */
  createServer(): Server {
    const server = new Server(
      { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
      { capabilities: { tools: {} } },
    );

    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: this.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as { type: "object" },
        annotations: tool.annotations,
      })),
    }));

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const tool = this.tools.find((candidate) => candidate.name === request.params.name);
      // A protocol-level fault, not a tool result: the client asked for
      // something that does not exist, and an `isError` result would hand that
      // to the MODEL to puzzle over instead of to the client that got it wrong.
      if (tool === undefined)
        throw new McpError(
          ErrorCode.MethodNotFound,
          `Unknown tool '${request.params.name}'. Available: ${this.tools.map((t) => t.name).join(", ")}.`,
        );

      try {
        const result = (await tool.call(request.params.arguments ?? {})) as Record<string, unknown>;
        return {
          // Text AND structured: an LLM client reads the text, a programmatic
          // one reads the object, and both see the same bytes.
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
          structuredContent: result,
        };
      } catch (error) {
        // A failed tool call IS a result — the model is meant to read the
        // message and correct itself, exactly as /ask's re-prompt does with the
        // validator's wording. Throwing would abort the turn instead.
        const message = (error as Error).message;
        this.log.warn(`mcp tool ${tool.name} failed: ${message}`);
        return { content: [{ type: "text" as const, text: message }], isError: true };
      }
    });

    return server;
  }
}
