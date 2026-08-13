// The streamable-HTTP MCP transport at `/mcp` (03-api.md §MCP plane).
//
// Stateless: a Server and a transport per request, closed when the response
// ends. The stateful mode exists to keep server-initiated SSE streams alive
// across requests, and nothing here pushes — every tool answers and is done. A
// session map would be state to expire, leak, and reason about for no gain.
import { All, Controller, Req, Res, UseGuards } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { RateLimitGuard } from "../common/rate-limit.guard.ts";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import { McpService } from "./mcp.service.ts";

// @ApiExcludeController: /mcp speaks JSON-RPC, not the REST envelope 03-api.md
// documents, and the e2e asserts the OpenAPI spec lists every REST path — a
// JSON-RPC endpoint described as one would be a lie in both directions.
// 03-api.md's endpoint table marks /mcp rate-limited. It was not, and that is
// not a cosmetic gap: `regenerate_digest` is the one write verb, it enqueues a
// job that makes a live plan-billed model call, and unguarded it had no per-IP
// bound at all. The rate-limit guard's own header says an endpoint outside it
// is "visibly outside it rather than silently exempted by a deny-list" — /mcp
// was exactly that silent exemption.
@UseGuards(RateLimitGuard)
@ApiExcludeController()
@Controller("mcp")
export class McpController {
  constructor(private readonly mcp: McpService) {}

  // @All: the transport itself handles POST (calls), GET (the notification
  // stream) and DELETE (session teardown), answering 405 for what stateless
  // mode does not support. Routing them by hand here would be a second
  // implementation of the transport's own method rules.
  @All()
  async handle(@Req() req: Request, @Res() res: Response): Promise<void> {
    const server = this.mcp.createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    // Close both when the response finishes, whether it finished normally or
    // the client hung up: a transport per request is only cheap if it is also
    // short-lived.
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    // `req.body` is already parsed by the global express.json (bootstrap.ts);
    // handing it over avoids the transport re-reading a consumed stream.
    await transport.handleRequest(req, res, req.body);
  }
}
