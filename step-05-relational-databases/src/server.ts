import { McpServer } from "@modelcontextprotocol/server";
import { registerAnswerBusinessQuestionTool } from "./tools/answer-business-question.js";
import { registerCompareDesignsTool } from "./tools/compare-designs.js";
import { registerDescribeSchemaTool } from "./tools/describe-schema.js";
import { registerListCompanyMembersTool } from "./tools/list-company-members.js";

/**
 * Per-request MCP server factory.
 *
 * `createMcpHandler` calls this on every request so no server instance or
 * request state is ever shared across concurrent calls in module scope.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });

  registerDescribeSchemaTool(server);
  registerAnswerBusinessQuestionTool(server);
  registerCompareDesignsTool(server);
  registerListCompanyMembersTool(server);

  return server;
}
