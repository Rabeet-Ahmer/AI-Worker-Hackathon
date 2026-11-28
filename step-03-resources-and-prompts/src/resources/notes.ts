import {
  type McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { getNote, listAllNoteSummaries, noteIdSchema } from "../notes/store.js";

const NOTE_URI_TEMPLATE = "note://{id}";

function extractNoteId(variable: string | string[] | undefined): string {
  if (typeof variable === "string") {
    return variable;
  }
  return Array.isArray(variable) ? (variable[0] ?? "") : "";
}

/** Registers the `note://{id}` resource template for listing and reading Stockroom notes. */
export function registerNoteResources(server: McpServer): void {
  const template = new ResourceTemplate(NOTE_URI_TEMPLATE, {
    list: async () => {
      const notes = await listAllNoteSummaries();
      return {
        resources: notes.map((note) => ({
          uri: `note://${note.id}`,
          name: note.title,
          title: note.title,
          description: `[${note.category}] Created ${note.createdAt}`,
          mimeType: "text/plain",
        })),
      };
    },
    complete: {
      id: async (value) => {
        const notes = await listAllNoteSummaries();
        return notes
          .map((note) => note.id)
          .filter((id) => id.startsWith(value));
      },
    },
  });

  server.registerResource(
    "note",
    template,
    {
      title: "Stockroom Account Note",
      description:
        "Read-only Stockroom account note stored in Workers KV and addressed by UUID (`note://{id}`).",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const rawId = extractNoteId(variables.id);
      const parsedId = noteIdSchema.safeParse(rawId);
      if (!parsedId.success) {
        throw new ResourceNotFoundError(
          uri.href,
          `Invalid note resource URI "${uri.href}". Call resources/list or list_notes for valid note IDs.`,
        );
      }

      const note = await getNote(parsedId.data);
      if (!note) {
        throw new ResourceNotFoundError(
          uri.href,
          `Note resource "${uri.href}" was not found. Call resources/list or list_notes for available notes.`,
        );
      }

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `[${note.category}] ${note.title}\nCreated: ${note.createdAt}\n\n${note.body}`,
          },
        ],
      };
    },
  );
}
