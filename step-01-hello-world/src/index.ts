import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.js";

// Created once when the Worker isolate starts; calls `createServer()` per request.
const mcpHandler = createMcpHandler(createServer, {
  route: "/mcp",
});

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response {
    const url = new URL(request.url);
    if (url.pathname !== "/mcp") {
      return new Response("Not Found", { status: 404 });
    }

    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
