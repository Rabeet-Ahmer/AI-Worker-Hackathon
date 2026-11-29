import { McpServer } from "@modelcontextprotocol/server";
import { registerSummarizeNotesPrompt } from "./prompts/summarize-notes.js";
import { registerNoteResources } from "./resources/notes.js";
import { registerCreateNoteTool } from "./tools/create-note.js";
import { registerDeleteNoteTool } from "./tools/delete-note.js";
import { registerGetNoteTool } from "./tools/get-note.js";
import { registerListCompanyMembersTool } from "./tools/list-company-members.js";
import { registerListNotesTool } from "./tools/list-notes.js";

export interface CreateServerOptions {
  /** Invoked when a note is created or deleted so active listeners can refresh `resources/list`. */
  onNotesChanged?: () => void;
}

/**
 * Per-request MCP server factory.
 *
 * `createMcpHandler` calls this on every request so no server instance or
 * request state is ever shared across concurrent calls in module scope.
 */
export function createServer(options: CreateServerOptions = {}): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0",
  });

  registerListNotesTool(server);
  registerGetNoteTool(server);
  registerCreateNoteTool(server, options.onNotesChanged);
  registerDeleteNoteTool(server, options.onNotesChanged);
  registerListCompanyMembersTool(server);
  registerNoteResources(server);
  registerSummarizeNotesPrompt(server);

  return server;
}
