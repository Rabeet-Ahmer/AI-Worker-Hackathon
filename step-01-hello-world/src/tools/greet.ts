import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const greetInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name must not be empty.")
    .max(100, "Name must be 100 characters or fewer.")
    .describe("The person's name to greet."),
});

const greetOutputSchema = z.object({
  greeting: z.string().describe("The generated greeting message."),
  name: z.string().describe("The trimmed name that was greeted."),
});

/** Registers the read-only `greet` tool on a per-request `McpServer` instance. */
export function registerGreetTool(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet User",
      description:
        "Return a friendly greeting for a given name. Use this when asked to greet or say hello to someone. Does not store names or look up user profiles.",
      inputSchema: greetInputSchema,
      outputSchema: greetOutputSchema,
      annotations: {
        title: "Greet User",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      const structuredContent = { greeting, name };

      return {
        content: [{ type: "text", text: greeting }],
        structuredContent,
      };
    },
  );
}
