# Step 01: Hello World — Notes

**Live MCP URL:** `https://learn-mcp-step-01.rabeetdev.workers.dev/mcp`

## What Was Built

A minimal, unauthenticated, stateless remote MCP server (`learn-mcp-step-01`) running on Cloudflare Workers over Streamable HTTP at `/mcp`:

- **Stateless handler (`src/index.ts`):** Instantiates `createMcpHandler` (from `agents/mcp/server`) once at module scope, routes `/mcp` to it, and returns `404 Not Found` for any other path.
- **Per-request server factory (`src/server.ts`):** `createServer()` builds a fresh `McpServer` (`@modelcontextprotocol/server` v2) and registers the tools on every request so no request state or server instance is shared across calls.
- **Tools (`src/tools/`):**
  - `greet`: Takes a required `name` string and returns a greeting as text and `structuredContent`.
  - `get_time`: Takes an optional IANA `timezone` (defaulting to `"UTC"`) and returns the formatted time and ISO timestamp, or a recoverable `isError: true` message if the timezone is invalid.

## Run Locally

From inside `step-01-hello-world/`:

```bash
npm install
npm run dev
```

This starts the Worker locally at `http://localhost:8787` (MCP endpoint: `http://localhost:8787/mcp`).

To inspect and call tools locally with the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector
```

Connect using **Streamable HTTP** transport to `http://localhost:8787/mcp`.

## Type-Check and Test

```bash
npm run typecheck   # generates worker-configuration.d.ts and runs TypeScript 7 (noEmit)
npm test            # runs Vitest in the Cloudflare Workers runtime (@cloudflare/vitest-plugin)
```

`test/server.test.ts` checks `404` routing, `tools/list`, `get_time` (default UTC, valid IANA timezone, invalid timezone error), and 20 concurrent `greet` calls verifying no state leaks across requests.

## Deploy

1. Log in to your bootcamp Cloudflare account:
   ```bash
   npx wrangler login
   ```
2. Deploy the Worker:
   ```bash
   npm run deploy
   ```
3. Copy the deployed `https://learn-mcp-step-01.<your-subdomain>.workers.dev` URL printed by Wrangler, append `/mcp`, update the **Live MCP URL** at the top of this file, and connect it as a custom connector in **claude.ai**, **Claude Desktop**, and **ChatGPT**.
