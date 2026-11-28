**Live MCP URL:** `https://learn-mcp-step-02.rabeetdev.workers.dev/mcp`

# Step 02: Designing Good Tools — Notes

## What Was Built

Refactored the Step 1 server into Stockroom's account-notes MCP server (`learn-mcp-step-02`) running on Cloudflare Workers over Streamable HTTP at `/mcp`, backed by Workers KV (`env.NOTES`):

- **Workers KV storage (`src/notes/store.ts`):** Notes are stored under `note:<uuid>` with summary metadata (`id`, `title`, `category`, `createdAt`) attached on `put` so `list_notes` avoids N+1 value reads. Memory inside a Worker isolate is never used because Cloudflare routes requests across multiple isolates and regions and evicts idle isolates—any in-memory data would disappear or be invisible to subsequent calls.
- **Notes toolset (`src/tools/`):**
  - `list_notes` (`src/tools/list-notes.ts`): Read-only (`readOnlyHint: true`, `idempotentHint: true`) summary listing with optional `category` enum (`account`, `follow_up`, `pricing`, `issue`, `general`), integer `limit` (`1–50`, default `20`), and `cursor` pagination.
  - `get_note` (`src/tools/get-note.ts`): Read-only (`readOnlyHint: true`, `idempotentHint: true`) full note lookup by UUID.
  - `create_note` (`src/tools/create-note.ts`): Write tool (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`) requiring trimmed `title` (`1–120`), `body` (`1–4000`), and `category` (defaulting to `general`), returning the generated UUID.
  - `delete_note` (`src/tools/delete-note.ts`): Destructive tool (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`) removing a note by UUID.
- **Structured output & annotations:** Every tool defines a Zod `outputSchema` and returns both a human-readable `content` text summary and typed `structuredContent`, plus `title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint` so Claude and ChatGPT can auto-allow read calls and prompt for confirmation before destructive deletes.
- **Recoverable errors (`src/tools/errors.ts`):** Missing notes, invalid inputs, bad/expired cursors, missing bindings, and corrupted KV JSON return `{ isError: true, content: [...] }` with actionable next steps (such as calling `list_notes`) rather than throwing opaque exceptions.
- **Bad vs. good comparison:** `src/tools/bad-note-tool.ts` (not registered on `src/server.ts`) implements an intentionally vague, loosely typed `"note"` tool for comparison against the split toolset in `tool-design-comparison.md`.

## Run Locally

From inside `step-02-tool-design/`:

```bash
npm install
npm run dev
```

This starts the Worker locally at `http://localhost:8787/mcp` with simulated local KV.

## Type-Check and Test

```bash
npm run typecheck   # generates worker-configuration.d.ts (with env.NOTES) and runs TypeScript 7
npm test            # runs Vitest in the Workers runtime (4 tests in test/server.test.ts)
```

`test/server.test.ts` verifies `/mcp` routing (`404` elsewhere), `tools/list` annotations, KV persistence across `create_note` -> `list_notes` -> `get_note` -> `delete_note`, category filtering, and recoverable `isError: true` responses for missing notes, invalid inputs, and corrupted KV records.

## Deploy and Client Verification

- Created the KV namespace with `npx wrangler kv namespace create NOTES` and bound `NOTES` in `wrangler.jsonc`.
- Deployed via `npm run deploy` to `https://learn-mcp-step-02.rabeetdev.workers.dev/mcp`.
- Tested tool selection across **Claude** (`claude.png`) and **ChatGPT** (`chatgpt.png`).
