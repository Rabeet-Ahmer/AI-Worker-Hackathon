import { getMcpAuthContext } from "agents/mcp/server";
import type { JWTPayload } from "jose";

export type CompanyRole = "admin" | "member";

export interface VerifiedAuthContext {
  userId: string;
  orgId: string;
  role: CompanyRole;
  scopes: string[];
  clientId: string;
}

export type ResolveAuthResult =
  | { ok: true; context: VerifiedAuthContext }
  | { ok: false; status: 401 | 403; error: string };

export interface CompanyMemberRecord {
  userId: string;
  name: string;
  email: string;
  role: CompanyRole;
  joinedAt: string;
}

/** Normalizes Better Auth organization roles (`owner`, `admin`, `member`) to `admin` or `member`. */
export function normalizeCompanyRole(rawRole: string): CompanyRole {
  return rawRole === "owner" || rawRole === "admin" ? "admin" : "member";
}

/**
 * Extracts and validates identity claims from a verified JWT access token, then
 * re-checks current company membership and role against D1 on every request.
 */
export async function resolveVerifiedAuthContext(
  db: D1Database,
  claims: JWTPayload,
): Promise<ResolveAuthResult> {
  const userId = typeof claims.sub === "string" ? claims.sub.trim() : "";
  const orgId = typeof claims.org_id === "string" ? claims.org_id.trim() : "";
  const clientId = typeof claims.azp === "string" ? claims.azp : typeof claims.client_id === "string" ? claims.client_id : "";

  if (!userId || !orgId) {
    return {
      ok: false,
      status: 401,
      error: "Access token is missing required user or company claims. Re-authenticate and select a company.",
    };
  }

  const membership = await db
    .prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1")
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!membership) {
    return {
      ok: false,
      status: 403,
      error: "You are no longer a member of the company bound to this token.",
    };
  }

  const scopeClaim = typeof claims.scope === "string" ? claims.scope : "";
  const scopes = scopeClaim
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  return {
    ok: true,
    context: {
      userId,
      orgId,
      role: normalizeCompanyRole(membership.role),
      scopes,
      clientId,
    },
  };
}

/**
 * Reads the verified auth context for the current MCP request from `AsyncLocalStorage`
 * populated by `createMcpHandler`.
 */
export function requireVerifiedAuthContext(): VerifiedAuthContext {
  const props = getMcpAuthContext()?.props;
  if (
    !props ||
    typeof props.userId !== "string" ||
    props.userId.length === 0 ||
    typeof props.orgId !== "string" ||
    props.orgId.length === 0 ||
    (props.role !== "admin" && props.role !== "member")
  ) {
    throw new Error("Authenticated user and company context are required for this operation.");
  }

  return {
    userId: props.userId,
    orgId: props.orgId,
    role: props.role,
    scopes: Array.isArray(props.scopes) ? (props.scopes as string[]) : [],
    clientId: typeof props.clientId === "string" ? props.clientId : "",
  };
}

/** Lists all members belonging to the caller's verified company from D1. */
export async function listCompanyMembers(
  db: D1Database,
  orgId: string,
): Promise<CompanyMemberRecord[]> {
  const result = await db
    .prepare(
      `SELECT m.userId as userId, u.name as name, u.email as email, m.role as role, m.createdAt as joinedAt
       FROM member m
       INNER JOIN "user" u ON u.id = m.userId
       WHERE m.organizationId = ?
       ORDER BY m.createdAt ASC`,
    )
    .bind(orgId)
    .all<{
      userId: string;
      name: string;
      email: string;
      role: string;
      joinedAt: string;
    }>();

  return result.results.map((row) => ({
    userId: row.userId,
    name: row.name,
    email: row.email,
    role: normalizeCompanyRole(row.role),
    joinedAt: String(row.joinedAt),
  }));
}
