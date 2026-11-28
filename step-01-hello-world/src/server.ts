import { McpServer } from "@modelcontextprotocol/server";
import { registerGetTimeTool } from "./tools/get-time.js";
import { registerGreetTool } from "./tools/greet.js";

/**
 * Per-request MCP server factory.
 *
 * `createMcpHandler` calls this on every request so no server instance or
 * request state is ever shared across concurrent calls in module scope.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  registerGreetTool(server);
  registerGetTimeTool(server);

  return server;
}
