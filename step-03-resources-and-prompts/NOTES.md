**Live MCP URL:** `https://learn-mcp-step-03.rabeetdev.workers.dev/mcp`

# Step 03: Resources and Prompts — Notes

## What Was Built

Extended Stockroom's account-notes MCP server (`learn-mcp-step-03`) on Cloudflare Workers (`/mcp`) with resources and a prompt alongside the existing Workers KV tools:

- **Notes as resources (`src/resources/notes.ts`, `src/notes/store.ts`):**
  - Registered a `ResourceTemplate` for `note://{id}` with `list` (`resources/list`), `complete.id`, and `read` (`resources/read`) handlers.
  - `resources/list` reuses `listAllNoteSummaries()` to read KV summary metadata without N+1 value reads, returning each note as `note://<uuid>` with `mimeType: "text/plain"`.
  - `resources/read` validates the UUID with `noteIdSchema`, reads the note from KV, returns its formatted text content (`[category] title`, `Created` timestamp, and `body`), and throws `ResourceNotFoundError` (`-32602`) for missing or invalid URIs.
- **List-changed notifications (`src/index.ts`, `src/server.ts`, `src/tools/create-note.ts`, `src/tools/delete-note.ts`):**
  - Wired `mcpHandler.notify.resourcesChanged()` into `create_note` and `delete_note` (only when a note is actually deleted) so active `subscriptions/listen` streams on the same handler instance receive `notifications/resources/list_changed`.
  - Because `createMcpHandler` from `agents/mcp/server` uses an isolate-local `InMemoryServerEventBus`, notifications reach only clients with an open `subscriptions/listen` stream on that same handler/isolate; Workers KV remains the source of truth for on-demand `resources/list` calls.
- **`summarize_notes` prompt (`src/prompts/summarize-notes.ts`):**
  - Registered `summarize_notes` with an optional string `tag` argument (with category autocomplete via `completable` over `NOTE_CATEGORIES`).
  - Its user message instructs the model to read any attached `note://{id}` resources first, use `list_notes` (passing `category` when `tag` matches a category) and `get_note` for unattached notes, and group the summary by Stockroom themes and action items.

## Why MCP Prompts Are Rarely Used Today — and How Skills Over MCP (Step 10) Differ

### Why MCP prompts are rarely used today
1. **Manual discovery and invocation:** Prompts are user-controlled templates (typically hidden behind a slash menu or UI picker). If a user asks in natural language ("summarize my pricing notes"), the model cannot choose or trigger a prompt on its own—the person must know the prompt exists and pick it explicitly.
2. **Uneven client support:** Several MCP clients focus primarily on tools (and resources) and either do not surface a prompt picker at all or treat prompts as plain text insertion, making prompt-based UX inconsistent across hosts.
3. **Flat string arguments and no progressive disclosure:** Prompt arguments are string-only, and calling `prompts/get` injects the full rendered message template into chat immediately—with no bundled reference files, no incremental loading, and no built-in content-change approval flow.

### How a skill served over MCP (Step 10) differs
| Aspect | MCP Prompt (Step 3) | Skill over MCP (Step 10) |
|---|---|---|
| **Who picks it** | **The user** picks it manually from a host menu or slash command. | **The model** picks it automatically when user intent matches the skill's metadata, without requiring the user to remember a command. |
| **When it loads** | Only when the user invokes `prompts/get`, dumping the whole template at once. | Uses **progressive disclosure**: short metadata (`skills/list`) is visible up front, and full instructions plus supporting `skill://` files (`resources/read`) load on demand when the task needs them (after client/user approval). |
| **Cross-client portability & governance** | Depends on host UI prompt pickers and delivers static per-call templates. | Travels with the MCP connector right beside its tools (no separate local install), keeps procedural "how-to" instructions out of tool descriptions, can be tailored per authenticated company (`cacheScope: "private"`), and re-triggers client approval whenever skill content changes. |

## Server Review: Tool, Resource, or Prompt — and What Should Move

Reviewed every registered capability across `src/server.ts`, `src/tools/`, `src/resources/`, and `src/prompts/`:

| Feature | Location | Primitive | Why it belongs here | Should it move or change? |
|---|---|---|---|---|
| `create_note` | `src/tools/create-note.ts` | **Tool** | Performs a side effect (writes a new record to Workers KV, generates a UUID, and triggers `resources/list_changed`) using model-supplied arguments (`title`, `body`, `category`). | **Keep as a tool.** Writes cannot be resources or prompts. |
| `delete_note` | `src/tools/delete-note.ts` | **Tool** | Performs an irreversible destructive mutation (`destructiveHint: true`) in Workers KV on a validated UUID so hosts can require confirmation. | **Keep as a tool.** |
| `list_notes` | `src/tools/list-notes.ts` | **Tool** | Model-controlled filtered/paginated query (`category`, `limit`, `cursor`) that lets the model discover note IDs mid-conversation without relying on the user to attach resources first. | **Keep as a tool** alongside `resources/list` so autonomous model workflows work in every client. |
| `get_note` | `src/tools/get-note.ts` | **Tool** | Model-controlled full-body lookup by UUID after `list_notes`. | **Keep as a tool for now**, alongside `note://{id}`. It duplicates `resources/read`'s data fetch (`getNote`), so we can share formatting logic, but it must stay a tool because models cannot invoke `resources/read` themselves and not all clients support resources equally. |
| `note` (`note://{id}`) | `src/resources/notes.ts` | **Resource** (template) | Read-only data with a fixed URI (`note://<uuid>`) designed for the **host app or user** to browse (`resources/list`) and attach to chat context (`resources/read`), with `list_changed` hints on create/delete. | **Keep as a resource.** No `subscribe`/`updated` needed yet because notes are immutable (there is no `update_note` tool). |
| `summarize_notes` | `src/prompts/summarize-notes.ts` | **Prompt** | Side-effect-free, user-selected template with an optional string `tag` argument that inserts instructions to combine attached `note://{id}` resources with `list_notes` and `get_note`. | **Move to a Skill over MCP (Step 10).** Today, users must manually pick the prompt from a UI menu (unsupported or hidden in some clients), so natural-language requests like *"summarize my pricing notes"* cannot trigger it. Moving this playbook into a skill lets the model load it automatically via progressive disclosure. |

### Minor code-hygiene note
- `src/tools/bad-note-tool.ts` is an intentionally flawed comparison sample carried over from Step 02 (`registerBadNoteTool`, never registered in `src/server.ts`). It can be deleted when cleaning up Step 03 so the server folder contains only active code.

## Run Locally and Test

From inside `step-03-resources-and-prompts/`:

```bash
npm run typecheck   # generates worker-configuration.d.ts and runs TypeScript 7
npm test            # runs Vitest in the Workers runtime (test/server.test.ts)
npm run dev         # local server at http://localhost:8787/mcp
```
