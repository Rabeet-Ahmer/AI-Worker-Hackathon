import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireVerifiedAuthContext } from "../auth/context.js";
import { listNotes, noteCategorySchema } from "../notes/store.js";
import { toToolError } from "./errors.js";

const listNotesInputSchema = z.object({
  category: noteCategorySchema
    .optional()
    .describe(
      "Optional category filter ('account', 'follow_up', 'pricing', 'issue', or 'general'). Omit to list notes across all categories.",
    ),
  limit: z
    .number()
    .int("Limit must be a whole number between 1 and 50.")
    .min(1, "Limit must be at least 1.")
    .max(50, "Limit must be 50 or fewer.")
    .default(20)
    .describe("Maximum number of note summaries to return (1–50). Defaults to 20."),
  cursor: z
    .string()
    .trim()
    .min(1, "Cursor must not be empty; omit cursor to start from the first page.")
    .max(512, "Cursor must be 512 characters or fewer; omit cursor to start from the first page.")
    .optional()
    .describe("Pagination cursor from a previous list_notes response to fetch the next page."),
});

const noteSummarySchema = z.object({
  id: z.string().describe("UUID of the note."),
  title: z.string().describe("Short title of the note."),
  category: noteCategorySchema.describe("Category of the note."),
  createdAt: z.string().describe("ISO-8601 UTC timestamp when the note was created."),
});

const listNotesOutputSchema = z.object({
  notes: z.array(noteSummarySchema).describe("Matching note summaries."),
  count: z.number().int().describe("Number of notes returned in this response."),
  hasMore: z.boolean().describe("True when additional notes may exist beyond this page."),
  nextCursor: z
    .string()
    .optional()
    .describe("Cursor to pass to list_notes to retrieve the next page when hasMore is true."),
});

/** Registers the read-only `list_notes` tool on a per-request `McpServer` instance. */
export function registerListNotesTool(server: McpServer): void {
  server.registerTool(
    "list_notes",
    {
      title: "List Notes",
      description:
        "List saved Stockroom account note summaries (UUID, title, category, createdAt) owned by the signed-in user in their active company, optionally filtered by category. Does not return full note bodies; use get_note for the full text.",
      inputSchema: listNotesInputSchema,
      outputSchema: listNotesOutputSchema,
      annotations: {
        title: "List Notes",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ category, limit, cursor }) => {
      try {
        const { orgId, userId } = requireVerifiedAuthContext();
        const result = await listNotes({
          owner: { orgId, userId },
          category,
          limit,
          cursor,
        });
        const structuredContent = {
          notes: result.notes,
          count: result.notes.length,
          hasMore: result.hasMore,
          ...(result.nextCursor !== undefined ? { nextCursor: result.nextCursor } : {}),
        };

        const summaryText =
          result.notes.length === 0
            ? category
              ? `No notes found in category "${category}".`
              : "No notes found."
            : `Found ${result.notes.length} note(s):\n${result.notes
                .map((note) => `- [${note.category}] ${note.title} (id: ${note.id})`)
                .join("\n")}${result.hasMore ? "\nMore notes are available; pass nextCursor to continue." : ""}`;

        return {
          content: [{ type: "text", text: summaryText }],
          structuredContent,
        };
      } catch (error) {
        return toToolError(error, "Unable to list notes right now. Retry list_notes.");
      }
    },
  );
}
