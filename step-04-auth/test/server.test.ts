import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { mcpHandler } from "../src/index.js";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

interface ToolErrorResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

interface AuthenticatedUser {
  token: string;
  userId: string;
  orgId: string;
  email: string;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const randomBytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64UrlEncode(randomBytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge };
}

function mergeCookies(existing: string, response: Response): string {
  const map = new Map<string, string>();
  for (const part of existing.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) {
      map.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
    }
  }

  const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const setCookies =
    typeof getSetCookie === "function"
      ? getSetCookie.call(response.headers)
      : response.headers.get("set-cookie")
        ? [response.headers.get("set-cookie")!]
        : [];

  for (const raw of setCookies) {
    const firstPart = raw.split(";")[0]?.trim() ?? "";
    const eq = firstPart.indexOf("=");
    if (eq > 0) {
      map.set(firstPart.slice(0, eq), firstPart.slice(eq + 1));
    }
  }

  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const payloadPart = jwt.split(".")[1];
  if (!payloadPart) {
    throw new Error("Expected JWT with payload");
  }
  const normalized = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
  const json = atob(normalized);
  return JSON.parse(json) as Record<string, unknown>;
}

async function registerDcrClient(redirectUri: string): Promise<string> {
  const res = await exports.default.fetch("http://localhost/api/auth/oauth2/register", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_name: "Vitest MCP Client",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { client_id: string };
  expect(body.client_id).toBeTruthy();
  return body.client_id;
}

function extractCsrfToken(html: string): string {
  const match = html.match(/name="csrf_token"\s+value="([^"]+)"/);
  if (!match?.[1]) {
    throw new Error("Expected csrf_token hidden input in HTML form");
  }
  return match[1];
}

async function signUpAndGetToken(params: {
  clientId: string;
  redirectUri: string;
  name: string;
  email: string;
  password: string;
}): Promise<AuthenticatedUser> {
  const { verifier, challenge } = await createPkcePair();
  const state = crypto.randomUUID();
  const authorizeUrl = new URL("http://localhost/api/auth/oauth2/authorize");
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", params.clientId);
  authorizeUrl.searchParams.set("redirect_uri", params.redirectUri);
  authorizeUrl.searchParams.set("scope", "openid profile email offline_access");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("code_challenge", challenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("resource", "http://localhost/mcp");

  // 1. Start /authorize while unauthenticated -> redirected to /login
  const authStart = await exports.default.fetch(authorizeUrl.toString(), {
    headers: { Host: "localhost" },
    redirect: "manual",
  });
  await authStart.arrayBuffer();
  expect(authStart.status).toBe(302);
  const loginLocation = authStart.headers.get("location");
  expect(loginLocation).toContain("/login");
  let cookie = mergeCookies("", authStart);

  // 1b. Fetch /login to get CSRF token & cookie
  const loginUrl = new URL(loginLocation!, "http://localhost");
  const loginGet = await exports.default.fetch(loginUrl.toString(), {
    headers: { Host: "localhost", ...(cookie ? { Cookie: cookie } : {}) },
  });
  expect(loginGet.status).toBe(200);
  cookie = mergeCookies(cookie, loginGet);
  const loginCsrf = extractCsrfToken(await loginGet.text());

  // 2. Submit signup on /login -> personal company created -> redirected to /consent
  const signupForm = new FormData();
  signupForm.set("csrf_token", loginCsrf);
  signupForm.set("mode", "signup");
  signupForm.set("name", params.name);
  signupForm.set("email", params.email);
  signupForm.set("password", params.password);
  signupForm.set("oauth_query", loginUrl.search.slice(1));

  const signupRes = await exports.default.fetch(loginUrl.toString(), {
    method: "POST",
    headers: {
      Host: "localhost",
      Origin: "http://localhost",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: signupForm,
    redirect: "manual",
  });
  expect(signupRes.status).toBe(302);
  cookie = mergeCookies(cookie, signupRes);
  const afterLoginLocation = signupRes.headers.get("location");
  expect(afterLoginLocation).toContain("/consent");

  // 2b. Fetch /consent to get CSRF token & cookie
  const consentUrl = new URL(afterLoginLocation!, "http://localhost");
  const consentGet = await exports.default.fetch(consentUrl.toString(), {
    headers: { Host: "localhost", Cookie: cookie },
  });
  expect(consentGet.status).toBe(200);
  cookie = mergeCookies(cookie, consentGet);
  const consentCsrf = extractCsrfToken(await consentGet.text());

  // 3. Approve consent on /consent -> redirected to client redirect_uri with code
  const consentForm = new FormData();
  consentForm.set("csrf_token", consentCsrf);
  consentForm.set("accept", "true");
  consentForm.set("oauth_query", consentUrl.search.slice(1));

  const consentRes = await exports.default.fetch(consentUrl.toString(), {
    method: "POST",
    headers: {
      Host: "localhost",
      Origin: "http://localhost",
      Cookie: cookie,
    },
    body: consentForm,
    redirect: "manual",
  });
  expect(consentRes.status).toBe(302);
  const callbackLocation = consentRes.headers.get("location");
  expect(callbackLocation).toContain(params.redirectUri);

  const callbackUrl = new URL(callbackLocation!);
  const code = callbackUrl.searchParams.get("code");
  expect(code).toBeTruthy();

  // 4. Exchange authorization code for JWT access token
  const tokenRes = await exports.default.fetch("http://localhost/api/auth/oauth2/token", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: params.clientId,
      code: code!,
      redirect_uri: params.redirectUri,
      code_verifier: verifier,
      resource: "http://localhost/mcp",
    }),
  });
  expect(tokenRes.status).toBe(200);
  const tokenBody = (await tokenRes.json()) as { access_token: string; token_type: string };
  expect(tokenBody.token_type.toLowerCase()).toBe("bearer");

  const claims = decodeJwtPayload(tokenBody.access_token);
  const userId = String(claims.sub ?? "");
  const orgId = String(claims.org_id ?? "");
  expect(userId.length).toBeGreaterThan(0);
  expect(orgId.length).toBeGreaterThan(0);

  return {
    token: tokenBody.access_token,
    userId,
    orgId,
    email: params.email,
  };
}

async function signInWithSelectedOrg(params: {
  clientId: string;
  redirectUri: string;
  email: string;
  password: string;
  targetOrgId: string;
}): Promise<AuthenticatedUser> {
  const { verifier, challenge } = await createPkcePair();
  const state = crypto.randomUUID();
  const authorizeUrl = new URL("http://localhost/api/auth/oauth2/authorize");
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", params.clientId);
  authorizeUrl.searchParams.set("redirect_uri", params.redirectUri);
  authorizeUrl.searchParams.set("scope", "openid profile email offline_access");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("code_challenge", challenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("resource", "http://localhost/mcp");

  const authStart = await exports.default.fetch(authorizeUrl.toString(), {
    headers: { Host: "localhost" },
    redirect: "manual",
  });
  const loginUrl = new URL(authStart.headers.get("location")!, "http://localhost");
  let cookie = mergeCookies("", authStart);

  const loginGet = await exports.default.fetch(loginUrl.toString(), {
    headers: { Host: "localhost", ...(cookie ? { Cookie: cookie } : {}) },
  });
  cookie = mergeCookies(cookie, loginGet);
  const loginCsrf = extractCsrfToken(await loginGet.text());

  const signinForm = new FormData();
  signinForm.set("csrf_token", loginCsrf);
  signinForm.set("mode", "signin");
  signinForm.set("email", params.email);
  signinForm.set("password", params.password);
  signinForm.set("oauth_query", loginUrl.search.slice(1));

  const signinRes = await exports.default.fetch(loginUrl.toString(), {
    method: "POST",
    headers: {
      Host: "localhost",
      Origin: "http://localhost",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: signinForm,
    redirect: "manual",
  });
  expect(signinRes.status).toBe(302);
  cookie = mergeCookies(cookie, signinRes);
  const selectOrgLocation = signinRes.headers.get("location")!;
  expect(selectOrgLocation).toContain("/select-organization");

  const selectOrgUrl = new URL(selectOrgLocation, "http://localhost");
  const selectGet = await exports.default.fetch(selectOrgUrl.toString(), {
    headers: { Host: "localhost", Cookie: cookie },
  });
  cookie = mergeCookies(cookie, selectGet);
  const selectCsrf = extractCsrfToken(await selectGet.text());

  const selectForm = new FormData();
  selectForm.set("csrf_token", selectCsrf);
  selectForm.set("organizationId", params.targetOrgId);
  selectForm.set("oauth_query", selectOrgUrl.search.slice(1));

  const selectRes = await exports.default.fetch(selectOrgUrl.toString(), {
    method: "POST",
    headers: { Host: "localhost", Origin: "http://localhost", Cookie: cookie },
    body: selectForm,
    redirect: "manual",
  });
  expect(selectRes.status).toBe(302);
  cookie = mergeCookies(cookie, selectRes);
  const consentLocation = selectRes.headers.get("location")!;
  expect(consentLocation).toContain("/consent");

  const consentUrl = new URL(consentLocation, "http://localhost");
  const consentGet = await exports.default.fetch(consentUrl.toString(), {
    headers: { Host: "localhost", Cookie: cookie },
  });
  cookie = mergeCookies(cookie, consentGet);
  const consentCsrf = extractCsrfToken(await consentGet.text());

  const consentForm = new FormData();
  consentForm.set("csrf_token", consentCsrf);
  consentForm.set("accept", "true");
  consentForm.set("oauth_query", consentUrl.search.slice(1));

  const consentRes = await exports.default.fetch(consentUrl.toString(), {
    method: "POST",
    headers: { Host: "localhost", Origin: "http://localhost", Cookie: cookie },
    body: consentForm,
    redirect: "manual",
  });
  expect(consentRes.status).toBe(302);
  const callbackUrl = new URL(consentRes.headers.get("location")!);
  const code = callbackUrl.searchParams.get("code")!;

  const tokenRes = await exports.default.fetch("http://localhost/api/auth/oauth2/token", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: params.clientId,
      code,
      redirect_uri: params.redirectUri,
      code_verifier: verifier,
      resource: "http://localhost/mcp",
    }),
  });
  expect(tokenRes.status).toBe(200);
  const tokenBody = (await tokenRes.json()) as { access_token: string };
  const claims = decodeJwtPayload(tokenBody.access_token);
  return {
    token: tokenBody.access_token,
    userId: String(claims.sub),
    orgId: String(claims.org_id),
    email: params.email,
  };
}

async function postMcp(
  method: string,
  params: Record<string, unknown> = {},
  token?: string,
  id: number | string = 1,
): Promise<{ status: number; headers: Headers; body: JsonRpcResponse }> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    }),
  });

  const contentType = response.headers.get("content-type") ?? "";
  let body: JsonRpcResponse;
  if (contentType.includes("text/event-stream")) {
    const raw = await response.text();
    const dataLine = raw
      .split(/\r?\n/)
      .find((line) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`Expected SSE data event, received: ${raw}`);
    }
    body = JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  } else {
    body = (await response.json()) as JsonRpcResponse;
  }

  return { status: response.status, headers: response.headers, body };
}

function expectRecoverableToolError(res: { status: number; body: JsonRpcResponse }): string {
  expect(res.status).toBe(200);
  expect(res.body.error).toBeUndefined();
  const result = res.body.result as ToolErrorResult;
  expect(result.isError).toBe(true);
  const text = result.content[0]?.text ?? "";
  expect(text.length).toBeGreaterThan(0);
  return text;
}

describe("learn-mcp-step-04", () => {
  const redirectUri = "https://claude.ai/api/mcp/auth_callback";
  let clientId = "";
  let alice: AuthenticatedUser;
  let bob: AuthenticatedUser;

  beforeAll(async () => {
    const migrations = (env as Env & { TEST_MIGRATIONS?: D1Migration[] }).TEST_MIGRATIONS ?? [];
    await applyD1Migrations(env.AUTH_DB, migrations);

    clientId = await registerDcrClient(redirectUri);
    alice = await signUpAndGetToken({
      clientId,
      redirectUri,
      name: "Alice Admin",
      email: "alice@stockroom.test",
      password: "password1234",
    });
    bob = await signUpAndGetToken({
      clientId,
      redirectUri,
      name: "Bob Member",
      email: "bob@stockroom.test",
      password: "password1234",
    });
  });

  it("rejects unauthenticated /mcp requests with 401 and RFC 9728 WWW-Authenticate header", async () => {
    const res = await postMcp("tools/list");
    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("Bearer");
    expect(wwwAuth).toContain("resource_metadata=");
    expect(wwwAuth).toContain("/.well-known/oauth-protected-resource");
  });

  it("publishes protected resource metadata and authorization server discovery metadata (CIMD + DCR)", async () => {
    const prmRes = await exports.default.fetch(
      "http://localhost/.well-known/oauth-protected-resource/mcp",
      { headers: { Host: "localhost" } },
    );
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prm.resource).toBe("http://localhost/mcp");
    expect(prm.authorization_servers).toContain("http://localhost/api/auth");

    const asRes = await exports.default.fetch(
      "http://localhost/.well-known/oauth-authorization-server",
      { headers: { Host: "localhost" } },
    );
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint?: string;
      client_id_metadata_document_supported?: boolean;
    };
    expect(asMeta.issuer).toBe("http://localhost/api/auth");
    expect(asMeta.authorization_endpoint).toContain("/oauth2/authorize");
    expect(asMeta.token_endpoint).toContain("/oauth2/token");
    expect(asMeta.client_id_metadata_document_supported).toBe(true);
    expect(asMeta.registration_endpoint).toContain("/oauth2/register");
  });

  it("scopes notes in KV by org:<orgId>:user:<userId>:note:<noteId> and enforces cross-user isolation", async () => {
    const created = await postMcp(
      "tools/call",
      {
        name: "create_note",
        arguments: {
          title: "Karachi Foods price list",
          body: "Called Ali at Karachi Foods; wants a price list on Friday.",
          category: "follow_up",
        },
      },
      alice.token,
    );
    expect(created.status).toBe(200);
    const noteId = (
      created.body.result as { structuredContent: { id: string } }
    ).structuredContent.id;

    // Verify exact KV key prefix in storage
    const storedRaw = await env.NOTES.get(
      `org:${alice.orgId}:user:${alice.userId}:note:${noteId}`,
    );
    expect(storedRaw).toContain("Karachi Foods");

    // Alice can list and read her note
    const aliceList = await postMcp("tools/call", { name: "list_notes", arguments: {} }, alice.token);
    const aliceNotes = (
      aliceList.body.result as { structuredContent: { notes: Array<{ id: string }> } }
    ).structuredContent.notes;
    expect(aliceNotes.some((n) => n.id === noteId)).toBe(true);

    // Bob cannot list, get, or delete Alice's note
    const bobList = await postMcp("tools/call", { name: "list_notes", arguments: {} }, bob.token);
    const bobNotes = (
      bobList.body.result as { structuredContent: { notes: Array<{ id: string }> } }
    ).structuredContent.notes;
    expect(bobNotes.some((n) => n.id === noteId)).toBe(false);

    const bobGet = await postMcp(
      "tools/call",
      { name: "get_note", arguments: { id: noteId } },
      bob.token,
    );
    const bobGetError = expectRecoverableToolError(bobGet);
    expect(bobGetError).toContain("was not found");

    const bobDelete = await postMcp(
      "tools/call",
      { name: "delete_note", arguments: { id: noteId } },
      bob.token,
    );
    expectRecoverableToolError(bobDelete);

    // Bob cannot read Alice's note via MCP resources either
    const bobResource = await postMcp("resources/read", { uri: `note://${noteId}` }, bob.token);
    expect(bobResource.body.error?.code).toBe(-32602);
  });

  it("allows company admins to call list_company_members and blocks members with a 403-style error", async () => {
    // Add Bob to Alice's company as a regular `member`
    await env.AUTH_DB.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), alice.orgId, bob.userId, "member", new Date().toISOString())
      .run();

    // Bob signs in and selects Alice's company
    const bobInAliceOrg = await signInWithSelectedOrg({
      clientId,
      redirectUri,
      email: bob.email,
      password: "password1234",
      targetOrgId: alice.orgId,
    });
    expect(bobInAliceOrg.orgId).toBe(alice.orgId);

    // Even inside the same company, Bob still cannot read Alice's personal notes
    const bobGetAliceNote = await postMcp(
      "tools/call",
      { name: "list_notes", arguments: {} },
      bobInAliceOrg.token,
    );
    const bobNotes = (
      bobGetAliceNote.body.result as { structuredContent: { notes: Array<{ id: string }> } }
    ).structuredContent.notes;
    expect(bobNotes).toHaveLength(0);

    // Bob (role: member) gets a clear 403-style error from list_company_members
    const memberCall = await postMcp(
      "tools/call",
      { name: "list_company_members", arguments: {} },
      bobInAliceOrg.token,
    );
    const memberError = expectRecoverableToolError(memberCall);
    expect(memberError).toContain("403");
    expect(memberError).toContain("member");

    // Alice (role: admin) can list both members in the company
    const adminCall = await postMcp(
      "tools/call",
      { name: "list_company_members", arguments: {} },
      alice.token,
    );
    expect(adminCall.status).toBe(200);
    const adminResult = adminCall.body.result as {
      isError?: boolean;
      structuredContent: {
        orgId: string;
        count: number;
        members: Array<{ email: string; role: string }>;
      };
    };
    expect(adminResult.isError).toBeUndefined();
    expect(adminResult.structuredContent.orgId).toBe(alice.orgId);
    expect(adminResult.structuredContent.count).toBe(2);
    expect(adminResult.structuredContent.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email: "alice@stockroom.test", role: "admin" }),
        expect.objectContaining({ email: "bob@stockroom.test", role: "member" }),
      ]),
    );

    // Removing Bob from Alice's company in D1 immediately revokes access on the next request
    await env.AUTH_DB.prepare(
      "DELETE FROM member WHERE organizationId = ? AND userId = ?",
    )
      .bind(alice.orgId, bob.userId)
      .run();

    const removedCall = await postMcp("tools/list", {}, bobInAliceOrg.token);
    expect(removedCall.status).toBe(403);
    expect(removedCall.body.error?.message).toContain("no longer a member");
  });

  it("advertises resources.listChanged and emits notifications on authenticated create and delete", async () => {
    const resourcesChangedSpy = vi.spyOn(mcpHandler.notify, "resourcesChanged");
    try {
      const created = await postMcp(
        "tools/call",
        {
          name: "create_note",
          arguments: {
            title: "Quetta Traders quote",
            body: "Send updated rice wholesale tier.",
            category: "pricing",
          },
        },
        alice.token,
      );
      const noteId = (
        created.body.result as { structuredContent: { id: string } }
      ).structuredContent.id;
      expect(resourcesChangedSpy).toHaveBeenCalledTimes(1);

      await postMcp(
        "tools/call",
        {
          name: "delete_note",
          arguments: { id: noteId },
        },
        alice.token,
      );
      expect(resourcesChangedSpy).toHaveBeenCalledTimes(2);
    } finally {
      resourcesChangedSpy.mockRestore();
    }
  });

  it("enforces security controls: CSRF/clickjacking headers, redirect URI validation, tampered tokens, and strict CORS", async () => {
    // 1. Tampered bearer token rejected with 401
    const badTokenRes = await postMcp("tools/list", {}, `${alice.token}tampered`);
    expect(badTokenRes.status).toBe(401);

    // 2. Hosted UI sets anti-clickjacking headers and rejects cross-site / missing-CSRF POST
    const loginGet = await exports.default.fetch("http://localhost/login", {
      headers: { Host: "localhost" },
    });
    expect(loginGet.status).toBe(200);
    expect(loginGet.headers.get("x-frame-options")).toBe("DENY");
    expect(loginGet.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(loginGet.headers.get("content-security-policy")).not.toContain("form-action");

    const crossOriginForm = new FormData();
    crossOriginForm.set("mode", "signin");
    crossOriginForm.set("email", "alice@stockroom.test");
    crossOriginForm.set("password", "password1234");
    const csrfBlocked = await exports.default.fetch("http://localhost/login", {
      method: "POST",
      headers: {
        Host: "localhost",
        Origin: "https://evil.example",
        "Sec-Fetch-Site": "cross-site",
      },
      body: crossOriginForm,
    });
    expect(csrfBlocked.status).toBe(403);

    // 3. Insecure non-HTTPS, non-loopback redirect URI rejected by DCR
    const badRedirectRes = await exports.default.fetch(
      "http://localhost/api/auth/oauth2/register",
      {
        method: "POST",
        headers: { Host: "localhost", "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Evil Client",
          redirect_uris: ["http://evil.example/callback"],
          token_endpoint_auth_method: "none",
        }),
      },
    );
    expect(badRedirectRes.status).toBe(400);

    // 4. Public OAuth discovery has wildcard CORS without credentials; cookie auth routes do not
    const discoveryRes = await exports.default.fetch(
      "http://localhost/.well-known/oauth-authorization-server",
      { headers: { Host: "localhost", Origin: "https://claude.ai" } },
    );
    expect(discoveryRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(discoveryRes.headers.get("access-control-allow-credentials")).toBeNull();

    const cookieEndpointRes = await exports.default.fetch(
      "http://localhost/api/auth/sign-in/email",
      {
        method: "POST",
        headers: {
          Host: "localhost",
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: "alice@stockroom.test", password: "wrong" }),
      },
    );
    expect(cookieEndpointRes.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("keeps the CSRF cookie stable across multiple /login visits during reconnect flows", async () => {
    const firstGet = await exports.default.fetch("http://localhost/login", {
      headers: { Host: "localhost" },
    });
    expect(firstGet.status).toBe(200);
    let cookie = mergeCookies("", firstGet);
    const firstCsrf = extractCsrfToken(await firstGet.text());

    // Simulate opening a second /login tab or reconnecting before submitting the first form.
    const secondGet = await exports.default.fetch("http://localhost/login", {
      headers: { Host: "localhost", Cookie: cookie },
    });
    expect(secondGet.status).toBe(200);
    cookie = mergeCookies(cookie, secondGet);

    const signinForm = new FormData();
    signinForm.set("csrf_token", firstCsrf);
    signinForm.set("mode", "signin");
    signinForm.set("email", "alice@stockroom.test");
    signinForm.set("password", "password1234");

    const submitFirst = await exports.default.fetch("http://localhost/login", {
      method: "POST",
      headers: {
        Host: "localhost",
        Origin: "http://localhost",
        Cookie: cookie,
      },
      body: signinForm,
    });
    expect(submitFirst.status).toBe(200);
    expect(await submitFirst.text()).toContain("You are connected");
  });

  it("handles browser Origin: null safely: allows same-origin fetch metadata with valid CSRF, blocks otherwise", async () => {
    const loginGet = await exports.default.fetch("http://localhost/login", {
      headers: { Host: "localhost" },
    });
    expect(loginGet.status).toBe(200);
    expect(loginGet.headers.get("referrer-policy")).toBe("same-origin");
    const cookie = mergeCookies("", loginGet);
    const csrf = extractCsrfToken(await loginGet.text());

    const makeForm = () => {
      const form = new FormData();
      form.set("csrf_token", csrf);
      form.set("mode", "signin");
      form.set("email", "alice@stockroom.test");
      form.set("password", "password1234");
      return form;
    };

    // Origin: null without Sec-Fetch-Site: same-origin is rejected
    const missingFetchSite = await exports.default.fetch("http://localhost/login", {
      method: "POST",
      headers: {
        Host: "localhost",
        Origin: "null",
        Cookie: cookie,
      },
      body: makeForm(),
    });
    expect(missingFetchSite.status).toBe(403);

    // Origin: null with Sec-Fetch-Site: same-origin and valid CSRF cookie/token succeeds
    const sameOriginNull = await exports.default.fetch("http://localhost/login", {
      method: "POST",
      headers: {
        Host: "localhost",
        Origin: "null",
        "Sec-Fetch-Site": "same-origin",
        Cookie: cookie,
      },
      body: makeForm(),
    });
    expect(sameOriginNull.status).toBe(200);
    expect(await sameOriginNull.text()).toContain("You are connected");
  });
});
