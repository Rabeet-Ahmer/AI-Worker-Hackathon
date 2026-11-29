import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireVerifiedAuthContext } from "../auth/context.js";
import { createNote, noteCategorySchema } from "../notes/store.js";
import { toToolError } from "./errors.js";

const createNoteInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title must not be empty. Provide a short 1–120 character summary title.")
    .max(120, "Title must be 120 characters or fewer. Shorten the title and put details in body.")
    .describe("Short summary title for the note (1–120 characters)."),
  body: z
    .string()
    .trim()
    .min(1, "Body must not be empty. Provide the note details (1–4000 characters).")
    .max(4000, "Body must be 4000 characters or fewer. Shorten the note text and retry.")
    .describe("Full note text (1–4000 characters), such as customer call details and next steps."),
  category: noteCategorySchema
    .default("general")
    .describe(
      "Note category ('account', 'follow_up', 'pricing', 'issue', or 'general'). Defaults to 'general'.",
    ),
});

const createNoteOutputSchema = z.object({
  id: z.string().describe("Generated UUID for the newly saved note."),
  title: z.string().describe("Saved title of the note."),
  category: noteCategorySchema.describe("Saved category of the note."),
  body: z.string().describe("Saved body text of the note."),
  createdAt: z.string().describe("ISO-8601 UTC timestamp when the note was created."),
});

/** Registers the `create_note` write tool on a per-request `McpServer` instance. */
export function registerCreateNoteTool(
  server: McpServer,
  onNotesChanged?: () => void,
): void {
  server.registerTool(
    "create_note",
    {
      title: "Create Note",
      description:
        "Create and persist a new Stockroom account note in Workers KV storage scoped to the signed-in user and company, returning its generated UUID. Use this when asked to save, log, or record a new note. Does not list, read, or delete existing notes.",
      inputSchema: createNoteInputSchema,
      outputSchema: createNoteOutputSchema,
      annotations: {
        title: "Create Note",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, body, category }) => {
      try {
        const { orgId, userId } = requireVerifiedAuthContext();
        const note = await createNote({
          owner: { orgId, userId },
          title,
          body,
          category,
        });
        onNotesChanged?.();

        return {
          content: [
            {
              type: "text",
              text: `Created [${note.category}] note "${note.title}" with id ${note.id}.`,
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
        return toToolError(error, "Unable to save the note right now. Retry create_note.");
      }
    },
  );
}
