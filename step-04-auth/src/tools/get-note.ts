import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireVerifiedAuthContext } from "../auth/context.js";
import { getNote, noteCategorySchema, noteIdSchema } from "../notes/store.js";
import { toolError, toToolError } from "./errors.js";

const getNoteInputSchema = z.object({
  id: noteIdSchema.describe(
    "UUID of the note to retrieve. Call list_notes first if you do not have the ID.",
  ),
});

const getNoteOutputSchema = z.object({
  id: z.string().describe("UUID of the note."),
  title: z.string().describe("Short title of the note."),
  category: noteCategorySchema.describe("Category of the note."),
  body: z.string().describe("Full note text."),
  createdAt: z.string().describe("ISO-8601 UTC timestamp when the note was created."),
});

/** Registers the read-only `get_note` tool on a per-request `McpServer` instance. */
export function registerGetNoteTool(server: McpServer): void {
  server.registerTool(
    "get_note",
    {
      title: "Get Note",
      description:
        "Retrieve the full title, category, body text, and timestamp of a single saved note owned by the signed-in user by its UUID. Call list_notes first if you do not have the note ID.",
      inputSchema: getNoteInputSchema,
      outputSchema: getNoteOutputSchema,
      annotations: {
        title: "Get Note",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      try {
        const { orgId, userId } = requireVerifiedAuthContext();
        const note = await getNote({ orgId, userId }, id);
        if (!note) {
          return toolError(
            `Note "${id}" was not found. Call list_notes to see existing note IDs.`,
          );
        }

        return {
          content: [
            {
              type: "text",
              text: `[${note.category}] ${note.title} (id: ${note.id}, created: ${note.createdAt})\n\n${note.body}`,
            },
          ],
          structuredContent: {
            id: note.id,
            title: note.title,
            category: note.category,
            body: note.body,
            createdAt: note.createdAt,
          },
        };
      } catch (error) {
        return toToolError(
          error,
          `Unable to read note "${id}". Call list_notes to verify the note ID and retry.`,
        );
      }
    },
  );
}
