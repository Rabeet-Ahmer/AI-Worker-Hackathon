import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireVerifiedAuthContext } from "../auth/context.js";
import { deleteNote, noteIdSchema } from "../notes/store.js";
import { toolError, toToolError } from "./errors.js";

const deleteNoteInputSchema = z.object({
  id: noteIdSchema.describe(
    "UUID of the note to permanently delete. Call list_notes if you need to find the ID.",
  ),
});

const deleteNoteOutputSchema = z.object({
  deleted: z.literal(true).describe("Indicates the note was deleted."),
  id: z.string().describe("UUID of the deleted note."),
  title: z.string().describe("Title of the deleted note."),
});

/** Registers the destructive `delete_note` tool on a per-request `McpServer` instance. */
export function registerDeleteNoteTool(
  server: McpServer,
  onNotesChanged?: () => void,
): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete Note",
      description:
        "Permanently delete a saved note owned by the signed-in user by its UUID from Workers KV storage. Use this only when asked to remove a specific note; call list_notes first if you do not have the note ID.",
      inputSchema: deleteNoteInputSchema,
      outputSchema: deleteNoteOutputSchema,
      annotations: {
        title: "Delete Note",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      try {
        const { orgId, userId } = requireVerifiedAuthContext();
        const deleted = await deleteNote({ orgId, userId }, id);
        if (!deleted) {
          return toolError(
            `Note "${id}" was not found, so nothing was deleted. Call list_notes to see existing note IDs.`,
          );
        }

        onNotesChanged?.();

        return {
          content: [
            {
              type: "text",
              text: `Deleted note "${deleted.title}" (id: ${deleted.id}).`,
            },
          ],
          structuredContent: {
            deleted: true,
            id: deleted.id,
            title: deleted.title,
          },
        };
      } catch (error) {
        return toToolError(
          error,
          `Unable to delete note "${id}". Call list_notes to verify the note ID and retry.`,
        );
      }
    },
  );
}
