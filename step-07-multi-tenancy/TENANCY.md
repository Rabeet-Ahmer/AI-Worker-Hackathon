# Tenancy Decision Record & Data Access Plan (`step-07-multi-tenancy`)

This document records the multi-tenant architecture decision for Stockroom's Sales MCP Server (`learn-mcp-step-07`), compares the three PostgreSQL/Neon isolation models, inventories every place the server touches company data, and records the cross-tenant isolation test results.

---

## 1. Business Context (Stockroom's Ask)

Stockroom serves two distinct customer profiles from a single Cloudflare Workers deployment:

1. **Small and medium distributors (default `shared` tier):** Many price-sensitive companies onboarding rapidly. They need strong data isolation without per-tenant infrastructure overhead.
2. **Large enterprise retailers (`enterprise` tier):** Customers who contractually require their own dedicated PostgreSQL database, isolated connection pool, point-in-time recovery boundary, and optionally their own corporate identity provider (OIDC SSO).

---

## 2. Comparison of Isolation Models

| Dimension | Shared Schema + Forced RLS (Pool) | Schema per Tenant (Bridge) | Database / Neon Project per Tenant (Silo) |
| --- | --- | --- | --- |
| **Isolation** | Logical isolation enforced by PostgreSQL `ENABLE` + `FORCE ROW LEVEL SECURITY` on every table (`org_id = current_setting('app.tenant_id', true)`), composite `(org_id, ...)` foreign keys, and a `NOBYPASSRLS` connector role. A bug in a query's `WHERE` clause still returns 0 cross-tenant rows, though a bug in `forTenant()` or an unguarded view could expose the shared pool. | Namespace isolation (`tenant_<id>.orders`). Queries must set `search_path` per transaction or qualify every table name. Still shares the same Postgres database catalog, roles, and connection pool; a misrouted `search_path` leaks across schemas. | Physical database boundary (`CREATE DATABASE` per tenant on Neon, or separate Neon project per tenant). No cross-tenant SQL query can span databases without `postgres_fdw`, and each tenant gets its own Cloudflare Hyperdrive config/pool. |
| **Cost** | Lowest cost per tenant. All shared-tier companies share one Neon database, one Hyperdrive config, and one scale-to-zero compute unit. | Moderate metadata overhead; high catalog bloat at scale (`N` tenants × 9+ tables bloats `pg_class` / `pg_attribute` / autovacuum). Still shares one database compute. | Higher per-tenant cost (separate Hyperdrive configuration, and if using separate Neon projects, separate compute/storage quotas). Best reserved for paying enterprise contracts. |
| **Migrations** | Single migration run (`npm run db:migrate`) updates every shared-tier tenant atomically in one transaction. | Must loop over every tenant schema (`N` times per migration). Partial failures leave schemas at different versions and require careful locking. | Must run numbered migrations across the shared database and every dedicated tenant database (`npm run db:migrate:all`), tracked in each database's `public.schema_migrations`. Manageable when dedicated databases are reserved for the `enterprise` tier. |
| **Noisy neighbours** | Shared IOPS, buffer cache, CPU, and connection pool. Mitigated with keyset pagination, capped limits (`<= 25`), composite `org_id` indexes, and per-company limits. | Still shares the same Postgres instance, WAL, buffer cache, and connection pool; offers almost no noisy-neighbour protection over shared tables. | Strong noisy-neighbour isolation: dedicated Hyperdrive connection pool and database-level isolation (and full compute/storage isolation if placed on a separate Neon project). |
| **Backups & restore** | Point-in-time restore (PITR) rolls back the entire shared database; restoring a single company requires branching to a timestamp and selectively extracting rows for `org_id`. | Same database-level PITR; per-schema `pg_dump` is possible but still shares WAL with other tenants. | Clean per-tenant backup (`pg_dump` of the single database) and per-tenant restore (or project-level PITR on a dedicated Neon project) without touching other companies. |
| **Compliance** | Meets standard SaaS security requirements when paired with forced RLS and audit logs, but some enterprise procurement/data-residency teams reject multi-tenant tables. | Rarely satisfies strict "dedicated database" compliance clauses because tenants still share `pg_catalog` and database-level settings. | Satisfies enterprise procurement requirements for dedicated database storage, independent credential/Hyperdrive boundaries, and isolated offboarding (drop/archive one database). |

---

## 3. Architecture Decision: Hybrid Pool + Silo

**Decision:** Use **shared schema with forced Row-Level Security (`shared` tier)** by default for most companies, and a **dedicated Neon database (`enterprise` tier)** for enterprise customers that require physical database isolation. We explicitly reject **schema per tenant** because it combines the migration complexity of `N` schemas with the shared compute/catalog risks of a single database.

### How the Hybrid Model Works

1. **Control-plane registry (`tenants` table in `AUTH_DB`):**
   - Stores `(org_id, tier, db_binding_name, created_at, updated_at)` alongside Better Auth's `organization` and `member` tables in Cloudflare D1 (`migrations/0002_tenants.sql`).
   - `tier` is `'shared'` (default, `db_binding_name = 'HYPERDRIVE'`) or `'enterprise'` (`db_binding_name = 'HYPERDRIVE_ENTERPRISE'`).
   - Storing `tenants` in `AUTH_DB` lets `resolveTenantContext()` determine the caller's membership, current role, tier, and target Hyperdrive binding in a single D1 lookup **before** opening any Postgres connection—so an enterprise tenant never depends on the shared Neon database to route its request.
2. **One Tenant Context per request (`src/tenant/context.ts`):**
   - Resolved once per `/mcp` request from the verified JWT (`sub`, `org_id`) plus a live D1 `member` + `tenants` query.
   - A token speaks for **one** company (`org_id`) for its entire lifetime. Removing a member or demoting an admin takes effect on the very next request.
3. **One Tenant Router (`src/db/router.ts` & `src/db/client.ts`):**
   - Tools call `forTenant(ctx, fn)` and **never** inspect `ctx.tier` or `ctx.dbBindingName`.
   - The router resolves the allowlisted Hyperdrive binding (`HYPERDRIVE` or `HYPERDRIVE_ENTERPRISE`, both with Hyperdrive query caching **disabled**) and opens a transaction-scoped connection where `SELECT set_config('app.tenant_id', $1, true)` binds `ctx.orgId` locally (`is_local = true`).
   - Even dedicated enterprise databases apply the exact same numbered migrations (`db/migrations/*.sql`) and forced RLS policies as defense in depth.

---

## 4. Inventory of Company Data Touchpoints & Tenant Context Flow

Every surface in `learn-mcp-step-07` that reads, writes, caches, or logs company data receives `TenantContext` (`{ orgId, userId, role, tier, dbBindingName, scopes, clientId, requestId }`) from `requireTenantContext()`:

| Surface | Touchpoint | Company Data Accessed | How It Gets `TenantContext` & Stays Isolated |
| --- | --- | --- | --- |
| **HTTP Entry & Auth** | `src/index.ts`, `src/auth/context.ts` | JWT `sub` + `org_id`, D1 `member` & `tenants` | `requireMcpAuth` verifies JWT signature, issuer, expiry, and RFC 8707 `resource`; `resolveTenantContext()` queries `member` + `tenants` in `AUTH_DB` on every request and attaches `TenantContext` to `ctx.props`. |
| **Tool: `describe_schema`** | `src/tools/describe-schema.ts` | `information_schema` & `pg_constraint` on target tenant DB | Calls `requireTenantContext()`, executes inside `forTenant(ctx, ...)`. Takes no `org_id` input. |
| **Tool: `answer_business_question`** | `src/tools/answer-business-question.ts` | `public.*` sales tables | Calls `requireTenantContext()`, binds `ctx.orgId` as `$1`, runs inside `forTenant(ctx, ...)` on shared or enterprise DB. Takes no `org_id` input. |
| **Tool: `compare_designs`** | `src/tools/compare-designs.ts` | `staging.flat_sales` vs `public.*` | Calls `requireTenantContext()`, binds `ctx.orgId` as `$1`, runs inside `forTenant(ctx, ...)`. Takes no `org_id` input. |
| **Tool: `list_orders`** | `src/tools/list-orders.ts` | `public.orders`, `public.customers`, `public.order_items`, `public.products` | Calls `requireTenantContext()`, binds `ctx.orgId` as `$1`, keyset-paginated inside `forTenant(ctx, ...)`. Takes no `org_id` input. |
| **Tool: `get_sales_summary`** | `src/tools/get-sales-summary.ts` | Aggregated totals on `public.*` | Calls `requireTenantContext()`, binds `ctx.orgId` as `$1`, runs inside `forTenant(ctx, ...)`. Takes no `org_id` input. |
| **Tool: `create_order`** | `src/tools/create-order.ts` | Inserts `public.orders` & `public.order_items` | Calls `requireTenantContext()`, resolves customer & SKUs strictly for `ctx.orgId` inside `forTenant(ctx, ...)`; identical `"not found"` error for missing vs cross-tenant IDs. |
| **Tool: `list_company_members`** | `src/tools/list-company-members.ts` | D1 `member` + `user` | Calls `requireTenantContext()`, enforces `role === "admin"` (`403`-style error for `member`), queries D1 scoped to `ctx.orgId`. |
| **Tool: `list_my_companies`** | `src/tools/list-my-companies.ts` | D1 `member` + `organization` + `tenants` | Calls `requireTenantContext()`, queries only companies where `userId = ctx.userId`, marks active `ctx.orgId`, and instructs user to reconnect to switch companies (never changes token's `orgId`). |
| **Tool: `get_company_settings`** | `src/tools/get-company-settings.ts` | KV `SETTINGS_KV` + Neon `public.company_settings` | Calls `requireTenantContext()`, checks KV under `tenantKey(ctx, "settings")`, falls back to `forTenant(ctx, ...)` on `public.company_settings`, caches back under `tenantKey(ctx, "settings")` with `cacheScope: "private"`. |
| **Tool: `update_company_settings`** | `src/tools/update-company-settings.ts` | Neon `public.company_settings` + KV `SETTINGS_KV` | Calls `requireTenantContext()`, enforces `role === "admin"`, upserts `public.company_settings` inside `forTenant(ctx, ...)`, invalidates/deletes `tenantKey(ctx, "settings")` in KV. |
| **Tool: `invite_member`** | `src/tools/invite-member.ts` | D1 `invitation` / `member` via Better Auth `organization` | Calls `requireTenantContext()`, enforces `role === "admin"`, creates invitation scoped strictly to `ctx.orgId` with `inviterId = ctx.userId`. |
| **Tool: `remove_member`** | `src/tools/remove-member.ts` | D1 `member` + `session` via Better Auth `organization` | Calls `requireTenantContext()`, enforces `role === "admin"`, removes member strictly within `ctx.orgId` (never accepts `orgId` input; blocks removing last admin). |
| **Resources** | `src/resources/company.ts` | `stockroom://company/settings`, `stockroom://orders/{orderId}` | Calls `requireTenantContext()`, reads settings via KV/Neon or single order via `forTenant(ctx, ...)`. Guessed cross-company `orderId` returns not-found. Marked with private scope metadata (`cacheScope: "private"`). |
| **Prompts** | `src/prompts/sales-brief.ts` | `company_sales_brief` | Calls `requireTenantContext()`, embeds verified `ctx.orgId` and caller role context into prompt guidance without accepting `org_id` or `user_id` args. |
| **Workers KV** | `SETTINGS_KV` via `src/tenant/helpers.ts` | Per-company settings cache | Every key built via `tenantKey(ctx, "settings")` -> `org:<orgId>:settings`. Keys reject empty/colon/path-traversal segments. |
| **Structured Logs** | `src/tenant/logger.ts` | Request & error telemetry | Every log line carries `{ requestId, orgId, userId, tier }` (never raw row data, passwords, or Postgres `DETAIL`). |
| **Future Primitives (Steps 11–15)** | `src/tenant/helpers.ts` | Durable Objects, Queues, Workflows, Tasks, Events | `tenantObjectName(ctx)` -> `org:<orgId>:user:<userId>` (or `org:<orgId>` for company scope); `TenantEnvelope` -> `{ orgId, userId, requestId }`. |

---

## 5. Per-Company OIDC Single Sign-On (`@better-auth/sso`)

### How This Differs from Step 4's Setup

- **Step 4 (`organization()` + `@better-auth/mcp` + `@better-auth/cimd`):** Every user signs in with email and password against Stockroom's own `AUTH_DB` credentials. Signing up automatically creates a personal company with `role = "admin"`.
- **Step 7 (`@better-auth/sso`):** An enterprise company admin links their own corporate OIDC identity provider (e.g. Okta, Microsoft Entra ID, Google Workspace) to their organization via `configure_company_sso` (or `/api/auth/sso/register`), stored in `ssoProvider`. When corporate staff click **Enterprise SSO** on `/login` (`/api/auth/sign-in/sso`), Better Auth authenticates them against their company's OIDC IdP, skips creating a personal company in `user.create.after` when `path.startsWith("/sso/")`, and automatically provisions them into the linked `organizationId` with `role = "member"` (`organizationProvisioning: { defaultRole: "member" }`).

### What Happens When Someone Belongs to Two Companies

1. **During OAuth connection (`postLogin.shouldRedirect`):** When a user belongs to only one company (for example, a new employee provisioned solely via enterprise SSO), Better Auth auto-sets `session.activeOrganizationId` to that single company and proceeds straight to `/consent`. When a user belongs to **two or more companies** (for example, their own `shared`-tier company plus an `enterprise`-tier company they joined via SSO or invitation), `postLogin.shouldRedirect` detects `orgIds.length > 1` and redirects to `/select-organization` so the user explicitly chooses which company the new MCP token will access.
2. **After connecting:** The issued JWT access token carries that single `org_id` claim for its entire lifetime. `list_my_companies` shows every company the user belongs to (highlighting the active token company), and instructs them to disconnect and reconnect if they want to switch companies—never mutating `org_id` inside a tool call.

---

## 6. Cross-Tenant Isolation Test Results (`tests/tenancy/`)

All automated checks were run after deploying `learn-mcp-step-07`:

- **`npm run typecheck`** (`wrangler types && tsc`): passed with 0 errors.
- **`npm test`** (`vitest run`): **3 test files passed, 20/20 tests passed**:
  - `tests/tenancy/helpers.test.ts` (4/4): verified `tenantKey`, `tenantObjectName`, `createTenantEnvelope`, and `validateTenantEnvelope` reject mismatched or malformed tenant/user IDs.
  - `tests/tenancy/isolation.test.ts` (4/4):
    - Verified no MCP tool or prompt input schema accepts `org_id`, `orgId`, `user_id`, or `userId`.
    - Verified `shared` (`HYPERDRIVE`) vs `enterprise` (`HYPERDRIVE_ENTERPRISE`) tenant routing, cross-tenant guessed order IDs (`find_orders`), guessed resource URIs (`stockroom://orders/{orderId}`), guessed KV settings keys (`tenantKey(ctx, "settings")`), and an unfiltered `SELECT` inside `forTenant` protected by Postgres RLS.
    - Verified switching to a non-member company returns 403, demoted admins are blocked from admin-only tools (`update_company_settings`, `invite_member`, `remove_member`) on the very next request, and removed members lose access immediately.
    - Verified optional per-company OIDC SSO (`configure_company_sso` + `/api/auth/sign-in/sso`) provisions staff as `member` without creating a personal organization.
  - `test/server.test.ts` (12/12): verified all 13 MCP tools, resources, prompts, OAuth consent/organization selection, and multi-tenant sales/settings flows.
- **`npm run test:rls`** (`node scripts/test-rls-matrix.ts --verify-planted-bugs`): passed on both Neon databases (`neondb` shared and `stockroom_enterprise` dedicated) across all 10 business tables and caught all 3 planted-bug checks.
- **Live production smoke test** against `https://learn-mcp-step-07.rabeetdev.workers.dev/mcp`: passed OAuth 2.1 + PKCE registration/login/consent, listed 13 tools, isolated `shared` vs `enterprise` orders (`ORD-SMK-A` vs `ORD-SMK-B`), blocked cross-tenant `stockroom://orders/ord_smoke_b` reads, verified `update_company_settings` + `get_company_settings` (`neon USD`), and verified `list_my_companies` tier (`enterprise`), then cleaned up all ephemeral test data.
