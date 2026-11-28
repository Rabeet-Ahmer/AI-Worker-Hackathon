# Bad vs. Good MCP Tool Design

This compares the deliberately broken [`note` tool](src/tools/bad-note-tool.ts) against the refactored notes toolset—especially [`create_note`](src/tools/create-note.ts) and its siblings ([`list_notes`](src/tools/list-notes.ts), [`get_note`](src/tools/get-note.ts), [`delete_note`](src/tools/delete-note.ts)).

## Side-by-side comparison

| Dimension | Bad: `note` (`src/tools/bad-note-tool.ts`) | Good: `create_note` + split tools (`src/tools/create-note.ts`) |
| --- | --- | --- |
| **Tool name** | `"note"` — noun only; gives no clue whether it creates, reads, lists, or deletes. | `"create_note"` — clear `verb_noun` name, separated from `list_notes`, `get_note`, and `delete_note`. |
| **Description** | Omitted — the model has to guess what the tool does and when to call it. | Explains what it does, what it returns (generated UUID), when to call it, and what it does *not* do. |
| **Input schema** | All fields optional, unconstrained `z.string()`, wrong/ambiguous field names (`data` vs. `body`), and no `.describe()`. | Required trimmed `title` (1–120) and `body` (1–4000), `category` enum (`account`, `follow_up`, `pricing`, `issue`, `general`) with default, and `.describe()` on every field. |
| **Read/write split & annotations** | Combines reads, creates, and deletes behind `action` and sets no annotations—hosts must assume worst-case permissions. | Separate read (`readOnlyHint: true`) and write/delete (`destructiveHint: true` on `delete_note`) tools so hosts can auto-allow reads and confirm deletes. |
| **Return value** | Returns `"ok"` with no note ID or `structuredContent`. | Returns a readable summary with the new UUID plus typed `structuredContent` validated against `outputSchema`. |
| **Error handling** | Throws opaque `Error("missing")` or silently writes empty/invalid data. | Returns `isError: true` with an actionable next step (e.g., *"Call list_notes to see existing note IDs."*). |

## Why the good version gets called correctly more often

1. **Tool selection starts with the name and description.** An LLM never reads your TypeScript implementation; it only sees each tool's name, description, and JSON Schema. When a tool is named `"note"` with no description, the model must guess whether `"note"` creates a note, searches notes, or reads one. Splitting into `list_notes`, `get_note`, `create_note`, and `delete_note` with explicit boundaries (*"Does not list, read, or delete existing notes"*) removes ambiguity so the model picks the right tool on the first turn.
2. **Tight schemas prevent bad arguments before execution.** In `"note"`, `action` could be guessed as `"add"`, `"new"`, `"create"`, `"read"`, or `"remove"`, and `category` could be any invented string. Using dedicated tools with Zod enums (`noteCategorySchema`), UUID validation (`noteIdSchema`), required fields, and length bounds forces valid arguments at the schema layer.
3. **Structured outputs with IDs enable multi-step workflows.** Returning `"ok"` after creating a note leaves the model unable to reference or fetch what it just created. Returning the generated `id` in both `content` and `structuredContent` lets the model chain `create_note` → `get_note` or `delete_note` reliably.
4. **Recoverable errors keep the model moving.** Throwing `"missing"` forces a generic failure, whereas returning `{ isError: true }` with `"Call list_notes to see existing note IDs"` gives the model the exact recovery step to self-correct.
