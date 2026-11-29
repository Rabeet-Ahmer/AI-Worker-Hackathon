**Live MCP URL:** `https://learn-mcp-step-04.rabeetdev.workers.dev/mcp`

**Project Defence:** [Video recording](https://drive.google.com/file/d/1rBkmUMzHRZIAYp1HLzhD9BTtobNg3KQI/view?usp=sharing)

# Step 04: Adding Authorization with Better Auth and D1 — Notes

## What Was Built

Protected Stockroom's account-notes MCP server (`learn-mcp-step-04`) with OAuth 2.1, Better Auth, and Cloudflare D1 so every `/mcp` request carries a verified user, active company (`orgId`), and live role (`admin` or `member`):

- **Cloudflare D1 Auth Database (`wrangler.jsonc`, `migrations/0001_better_auth.sql`):**
  - Created D1 database `learn-mcp-step-04-auth` and bound it as `AUTH_DB`.
  - Applied the generated Better Auth SQLite schema (`user`, `session`, `account`, `verification`, `jwks`, `organization`, `member`, `invitation`, and `oauth*` tables) locally and remotely.
- **Better Auth + MCP 2026-07-28 + Organization Plugin (`src/auth/config.ts`, `src/auth/ui.ts`):**
  - Configured Better Auth per request using native D1 (`database: env.AUTH_DB`), `emailAndPassword`, `jwt()`, `organization()`, `@better-auth/mcp`, and `@better-auth/cimd` (`metadataProfile: "mcp-2026-07-28"`).
  - Used a Workers-safe `fetchClientMetadataResource` (`redirect: "manual"`) paired with Wrangler's `global_fetch_strictly_public` compatibility flag to block redirects and private/loopback SSRF targets during CIMD metadata fetches.
  - Enabled Dynamic Client Registration (`allowDynamicClientRegistration: true`, `allowUnauthenticatedClientRegistration: true`, `clientRegistrationDefaultApplicationType: "infer"`) strictly as a fallback for clients that do not use CIMD yet.
  - Added `databaseHooks` so new users automatically get a personal company (`role: "admin"`) and active company set on their session, plus `postLogin` (`/select-organization`) and `customAccessTokenClaims` so the selected `org_id` is bound into issued access tokens.
  - Built hosted HTML flows at `/login`, `/select-organization`, and `/consent`.
- **Protected `/mcp` Endpoint & Live Membership Check (`src/index.ts`, `src/auth/context.ts`):**
  - Wrapped `/mcp` (`POST`, `GET`, `DELETE`; `OPTIONS` passes through for CORS preflight) with `requireMcpAuth(..., { resource: "${origin}/mcp" })`, returning `401` with RFC 9728 `WWW-Authenticate` (`resource_metadata`) when unauthenticated and validating signature, issuer, RFC 8707 `audience`, and expiry on Bearer tokens.
  - On every authenticated request, `resolveVerifiedAuthContext()` reads `sub` and `org_id` from the verified JWT and re-queries `member` in `AUTH_DB` so removed or demoted users lose access immediately.
  - Passed verified `{ userId, orgId, role, scopes, clientId }` into `createMcpHandler` via `ExecutionContext.props`, read inside tools and resources via `requireVerifiedAuthContext()` (`getMcpAuthContext()`).
- **Per-User KV Scoping & Admin Tool (`src/notes/store.ts`, `src/tools/`, `src/resources/notes.ts`):**
  - Prefixed every Workers KV key and `kv.list` query with `org:<orgId>:user:<userId>:note:<noteId>` so users only see and modify their own notes.
  - Added `list_company_members` (`src/tools/list-company-members.ts`), which returns a clear `403`-style `isError: true` response for `member` callers and lists company members from `AUTH_DB` for `admin` callers.

## Client Registration: Claude vs. ChatGPT

- **Claude (`claude.ai` and Claude Desktop):** Supports **Client ID Metadata Documents (CIMD)** (`oauth_cimd`, preferred by MCP 2026-07-28 and advertised via `client_id_metadata_document_supported: true`) as well as **Dynamic Client Registration (DCR)** (`oauth_dcr`) as fallback.
- **ChatGPT (custom MCP server):** Commonly uses **Dynamic Client Registration (DCR)** (`POST /api/auth/oauth2/register`) unless configured with a CIMD client URL, so keeping DCR enabled as the fallback ensures both Claude and ChatGPT connect seamlessly.

## Security Review & Hardening Applied

1. **CSRF & Anti-Clickjacking on Hosted Auth UI (`src/auth/ui.ts`):** Added HMAC-SHA256 CSRF tokens bound to `BETTER_AUTH_SECRET`, route path, expiry, and an `HttpOnly; SameSite=Lax` nonce cookie (`__stockroom_ui_csrf`), enforced `Sec-Fetch-Site` and `Origin`/`Referer` matching on `POST`, and added `X-Frame-Options: DENY`, `Content-Security-Policy` (`frame-ancestors 'none'; form-action 'self'`), `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.
2. **Redirect URI & OAuth Query Safety (`src/auth/ui.ts`):** Removed fallback redirection to raw `oauth_query` in `POST /login` and added `isSafeInternalPath` checks so redirects only come from Better Auth's signed authorization state; verified DCR rejects insecure non-HTTPS, non-loopback `redirect_uris`.
3. **Secret & Runtime Hardening (`src/auth/config.ts`, `src/index.ts`):** Enforced 32+ character `BETTER_AUTH_SECRET`, added `resolveCanonicalOrigin` (`BETTER_AUTH_URL` override support), made `createAuth` lazy per route (avoiding unawaited D1 initialization on `GET /login`), and added a top-level `try/catch` returning generic `500` responses without leaking internals.
4. **Strict CORS Separation (`src/index.ts`):** Scoped `Access-Control-Allow-Origin: *` (with `Access-Control-Allow-Credentials` removed) exclusively to `/mcp` and public OAuth/discovery endpoints (`/.well-known/*`, `/api/auth/jwks`, `/api/auth/oauth2/token`, `/api/auth/oauth2/register`, `/api/auth/oauth2/userinfo`, `/api/auth/oauth2/introspect`, `/api/auth/oauth2/revoke`), keeping cookie-based auth routes strictly same-origin.

## Verification

- `tsc -p step-04-auth/tsconfig.json`: passed (`0` errors).
- `npm test` (`vitest run` in `step-04-auth/`): **6/6 tests passed** in `test/server.test.ts` (401 + `WWW-Authenticate` challenge, PRM & AS discovery metadata, KV key prefix & cross-user isolation, `admin` vs. `member` 403 on `list_company_members` + live D1 removal check, `resources.listChanged` notifications, and CSRF/redirect/tampered-token/CORS security checks).
- Tested live in **Claude** (`claude.png`) and **ChatGPT** (`chatgpt.png`), plus live HTTP checks against `https://learn-mcp-step-04.rabeetdev.workers.dev`.

## Run Locally and Test

From inside `step-04-auth/`:

```bash
cp .dev.vars.example .dev.vars       # set BETTER_AUTH_SECRET (32+ chars)
npx wrangler d1 migrations apply learn-mcp-step-04-auth --local
npm run typecheck                    # generates worker-configuration.d.ts and runs TypeScript 7
npm test                             # runs Vitest in the Workers runtime (test/server.test.ts)
npm run dev                          # local server at http://localhost:8787/mcp
```
