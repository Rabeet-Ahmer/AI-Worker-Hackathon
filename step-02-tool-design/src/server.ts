import { McpServer } from "@modelcontextprotocol/server";
import { registerCreateNoteTool } from "./tools/create-note.js";
import { registerDeleteNoteTool } from "./tools/delete-note.js";
import { registerGetNoteTool } from "./tools/get-note.js";
import { registerListNotesTool } from "./tools/list-notes.js";

/**
 * Per-request MCP server factory.
 *
 * `createMcpHandler` calls this on every request so no server instance or
 * request state is ever shared across concurrent calls in module scope.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.1.0",
  });

  registerListNotesTool(server);
  registerGetNoteTool(server);
  registerCreateNoteTool(server);
  registerDeleteNoteTool(server);

  return server;
}
