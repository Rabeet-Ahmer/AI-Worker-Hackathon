import { type McpServer, completable } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NOTE_CATEGORIES, type NoteCategory } from "../notes/store.js";

const summarizeNotesArgsSchema = z.object({
  tag: completable(
    z
      .string()
      .trim()
      .max(64, "Tag must be 64 characters or fewer.")
      .describe(
        `Optional category (${NOTE_CATEGORIES.join(", ")}) or topic tag to focus the summary.`,
      ),
    (value) => NOTE_CATEGORIES.filter((category) => category.startsWith(value ?? "")),
  ).optional(),
});

function isNoteCategory(value: string): value is NoteCategory {
  return (NOTE_CATEGORIES as readonly string[]).includes(value);
}

function buildSummarizePromptText(rawTag?: string): string {
  const tag = rawTag?.trim();
  const scopeLine = tag
    ? isNoteCategory(tag)
      ? `Focus only on Stockroom notes in the "${tag}" category.`
      : `Focus only on Stockroom notes related to "${tag}".`
    : "Include all saved Stockroom account notes.";

  const listGuidance = tag
    ? isNoteCategory(tag)
      ? `Call \`list_notes\` with \`category: "${tag}"\` (and follow \`nextCursor\` if \`hasMore\` is true) to find every matching note ID.`
      : `Call \`list_notes\` (paging with \`nextCursor\` if \`hasMore\` is true) to inspect note summaries, then read notes that may match "${tag}".`
    : "Call `list_notes` (paging with `nextCursor` if `hasMore` is true) to discover all saved notes.";

  return [
    `Prepare a concise Stockroom notes summary. ${scopeLine}`,
    "",
    "How to gather the notes:",
    "1. Check any `note://{id}` resources already attached to this conversation first so you don't re-fetch notes you already have.",
    `2. ${listGuidance}`,
    "3. For any relevant note not already attached as a `note://{id}` resource, call `get_note` with its UUID to read the full body.",
    "",
    "How to format the summary:",
    "- Group highlights by theme or category (`account`, `follow_up`, `pricing`, `issue`, `general`).",
    "- Call out concrete action items, owners, and due dates.",
    "- Reference each note by title and UUID (or `note://{id}` URI).",
    "- If no matching notes exist, say so clearly instead of guessing.",
  ].join("\n");
}

/** Registers the `summarize_notes` MCP prompt on a per-request `McpServer` instance. */
export function registerSummarizeNotesPrompt(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Notes",
      description:
        "Summarize saved Stockroom account notes using attached note://{id} resources and the notes tools, optionally scoped by category or tag.",
      argsSchema: summarizeNotesArgsSchema,
    },
    ({ tag }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: buildSummarizePromptText(tag),
          },
        },
      ],
    }),
  );
}
