import { McpServer } from "@modelcontextprotocol/server";
import { registerSalesBriefPrompt } from "./prompts/sales-brief.js";
import { registerCompanyResources } from "./resources/company.js";
import { registerAnswerBusinessQuestionTool } from "./tools/answer-business-question.js";
import { registerCompareDesignsTool } from "./tools/compare-designs.js";
import { registerConfigureCompanySsoTool } from "./tools/configure-company-sso.js";
import { registerCreateOrderTool } from "./tools/create-order.js";
import { registerDescribeSchemaTool } from "./tools/describe-schema.js";
import { registerGetCompanySettingsTool } from "./tools/get-company-settings.js";
import { registerGetSalesSummaryTool } from "./tools/get-sales-summary.js";
import { registerInviteMemberTool } from "./tools/invite-member.js";
import { registerListCompanyMembersTool } from "./tools/list-company-members.js";
import { registerListMyCompaniesTool } from "./tools/list-my-companies.js";
import { registerListOrdersTool } from "./tools/list-orders.js";
import { registerRemoveMemberTool } from "./tools/remove-member.js";
import { registerUpdateCompanySettingsTool } from "./tools/update-company-settings.js";

/**
 * Per-request MCP server factory.
 *
 * `createMcpHandler` calls this on every request so no server instance or
 * request state is ever shared across concurrent calls in module scope.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-07",
    version: "0.1.0",
  });

  // Sales data tools
  registerDescribeSchemaTool(server);
  registerAnswerBusinessQuestionTool(server);
  registerCompareDesignsTool(server);
  registerListOrdersTool(server);
  registerGetSalesSummaryTool(server);
  registerCreateOrderTool(server);

  // Multi-tenant company, settings, membership, and SSO tools
  registerListMyCompaniesTool(server);
  registerListCompanyMembersTool(server);
  registerGetCompanySettingsTool(server);
  registerUpdateCompanySettingsTool(server);
  registerInviteMemberTool(server);
  registerRemoveMemberTool(server);
  registerConfigureCompanySsoTool(server);

  // Tenant-scoped resources and prompts
  registerCompanyResources(server);
  registerSalesBriefPrompt(server);

  return server;
}
