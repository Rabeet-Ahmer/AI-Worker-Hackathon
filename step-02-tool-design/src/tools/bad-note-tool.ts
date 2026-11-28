import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

/**
 * Intentionally badly designed tool for Step 02 comparison ONLY.
 * Do NOT register this on the live server (`src/server.ts`).
 */
export function registerBadNoteTool(server: McpServer): void {
  server.registerTool(
    // Vague name: does not tell the model what action this performs.
    "note",
    {
      // No `title`, no `description`, no `outputSchema`, and no `annotations`.
      // Loose schema: every field is an unconstrained optional string with no `.describe()`.
      inputSchema: z.object({
        action: z.string().optional(),
        id: z.string().optional(),
        title: z.string().optional(),
        data: z.string().optional(),
        category: z.string().optional(),
      }),
    },
    async ({ action, id, title, data }) => {
      if (action === "get") {
        // Throws or returns raw null string instead of a recoverable error.
        const value = await env.NOTES.get(id ?? "");
        if (!value) {
          throw new Error("missing");
        }
        return { content: [{ type: "text", text: value }] };
      }

      if (action === "delete") {
        await env.NOTES.delete(id ?? "");
        return { content: [{ type: "text", text: "ok" }] };
      }

      // Bare "ok" return leaves the model with no generated ID for follow-up calls.
      const key = crypto.randomUUID();
      await env.NOTES.put(key, JSON.stringify({ title, data }));
      return {
        content: [{ type: "text", text: "ok" }],
      };
    },
  );
}
