/**
 * `/mcp` as an OAuth resource server for Signet (stubbed): RFC 9728
 * protected resource metadata, and bearer access tokens verified as JWTs
 * against the provider's keys. A missing or invalid token is a 401 that
 * points the client at the metadata; a token without the `drive` scope, or
 * for a subject no JiveDrive user is linked to, is a 403.
 */
import { afterEach, describe, expect, it } from "bun:test";
import type { Database } from "bun:sqlite";
import type { Hono } from "hono";
import { createShare, linkUserOidcSubject } from "../src/db/repository";
import type { ServerEnv } from "../src/server";
import {
  ISSUER,
  ORIGIN,
  RESOURCE,
  createOidcTestApp,
} from "./oidc-test-helpers";

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const METADATA_URL = `${ORIGIN}/.well-known/oauth-protected-resource/mcp`;

/**
 * POST one JSON-RPC request to /mcp.
 *
 * @param app - the app under test
 * @param method - JSON-RPC method
 * @param params - JSON-RPC params
 * @param authorization - the Authorization header, if any
 * @returns the raw response
 */
function rpc(
  app: Hono<ServerEnv>,
  method: string,
  params: Record<string, unknown> = {},
  authorization?: string,
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (authorization) headers.Authorization = authorization;
  return Promise.resolve(
    app.request("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
}

/** An app with alice linked to `sub-alice`. */
async function setup() {
  const env = await createOidcTestApp(databases);
  linkUserOidcSubject(env.db, env.alice.id, "sub-alice");
  return env;
}

describe("protected resource metadata", () => {
  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ]) {
    it(`is served at ${path}`, async () => {
      const env = await setup();
      const res = await env.app.request(path);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        resource: RESOURCE,
        authorization_servers: [ISSUER],
        scopes_supported: ["drive"],
        bearer_methods_supported: ["header"],
        resource_name: "JiveDrive",
      });
    });
  }

  it("no longer serves authorization server metadata or the OAuth endpoints", async () => {
    const env = await setup();
    expect(
      (await env.app.request("/.well-known/oauth-authorization-server")).status,
    ).toBe(404);
    for (const path of ["/oauth/register", "/oauth/token", "/oauth/revoke"]) {
      expect((await env.app.request(path, { method: "POST" })).status).toBe(
        404,
      );
    }
    expect((await env.app.request("/oauth/authorize")).status).toBe(404);
    expect((await env.app.request("/api/oauth/grants")).status).toBe(404);
  });
});

describe("/mcp bearer authentication", () => {
  it("is 401 without a token, pointing at the resource metadata", async () => {
    const env = await setup();
    const res = await rpc(env.app, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${METADATA_URL}"`,
    );
  });

  it("is 401 for a non-bearer Authorization header", async () => {
    const env = await setup();
    const res = await rpc(env.app, "tools/list", {}, "Basic YTpi");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${METADATA_URL}"`,
    );
  });

  it("accepts a valid token and runs the tools as the linked user", async () => {
    const env = await setup();
    createShare(env.db, {
      ownerUserId: env.bob.id,
      recipientUserId: env.alice.id,
      folder: "projects",
    });
    const token = await env.provider.mintAccessToken({ sub: "sub-alice" });
    const list = await rpc(env.app, "tools/list", {}, `Bearer ${token}`);
    expect(list.status).toBe(200);
    const tools = ((await list.json()) as { result: { tools: unknown[] } })
      .result.tools;
    expect(tools.length).toBeGreaterThan(0);

    const spaces = await rpc(
      env.app,
      "tools/call",
      { name: "list_spaces", arguments: {} },
      `bearer ${token}`,
    );
    const body = (await spaces.json()) as {
      result: { structuredContent: { spaces: { space: string }[] } };
    };
    expect(body.result.structuredContent.spaces.map((s) => s.space)).toEqual(
      expect.arrayContaining(["own"]),
    );
    expect(body.result.structuredContent.spaces).toHaveLength(2);
  });

  /**
   * Expect a token to be refused with 401 invalid_token.
   *
   * @param app - the app under test
   * @param token - the bearer token
   */
  async function expectInvalidToken(app: Hono<ServerEnv>, token: string) {
    const res = await rpc(app, "tools/list", {}, `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer error="invalid_token", resource_metadata="${METADATA_URL}"`,
    );
    expect(((await res.json()) as { code: string }).code).toBe("unauthorized");
  }

  it("is 401 invalid_token for a bad signature", async () => {
    const env = await setup();
    const now = Math.floor(Date.now() / 1000);
    await expectInvalidToken(
      env.app,
      await env.provider.signToken(
        {
          iss: ISSUER,
          aud: RESOURCE,
          sub: "sub-alice",
          iat: now,
          exp: now + 3600,
          scope: "drive",
        },
        { foreignKey: true },
      ),
    );
  });

  it("is 401 invalid_token for a wrong issuer or audience", async () => {
    const env = await setup();
    for (const claims of [
      { iss: "https://evil.example.com" },
      { aud: "jivedrive" },
      { aud: "https://other.example.com/mcp" },
    ]) {
      await expectInvalidToken(
        env.app,
        await env.provider.mintAccessToken({ sub: "sub-alice", claims }),
      );
    }
  });

  it("is 401 invalid_token for an expired or not-yet-valid token", async () => {
    const env = await setup();
    const now = Math.floor(Date.now() / 1000);
    for (const claims of [
      { iat: now - 7200, exp: now - 3600 },
      { nbf: now + 3600 },
    ]) {
      await expectInvalidToken(
        env.app,
        await env.provider.mintAccessToken({ sub: "sub-alice", claims }),
      );
    }
  });

  it("is 401 invalid_token for garbage and for a token without a subject", async () => {
    const env = await setup();
    await expectInvalidToken(env.app, "not-a-jwt");
    await expectInvalidToken(
      env.app,
      await env.provider.mintAccessToken({
        sub: "sub-alice",
        claims: { sub: undefined },
      }),
    );
  });

  it("is 403 insufficient_scope without the drive scope", async () => {
    const env = await setup();
    for (const scope of ["openid profile", "drives", ""]) {
      const token = await env.provider.mintAccessToken({
        sub: "sub-alice",
        scope,
      });
      const res = await rpc(env.app, "tools/list", {}, `Bearer ${token}`);
      expect(res.status).toBe(403);
      expect(res.headers.get("www-authenticate")).toBe(
        `Bearer error="insufficient_scope", scope="drive", resource_metadata="${METADATA_URL}"`,
      );
      expect(((await res.json()) as { code: string }).code).toBe(
        "insufficient_scope",
      );
    }
  });

  it("is 403 for a subject no JiveDrive user is linked to", async () => {
    const env = await setup();
    const token = await env.provider.mintAccessToken({ sub: "stub-bob" });
    const res = await rpc(env.app, "tools/list", {}, `Bearer ${token}`);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe("account_not_linked");
    expect(body.error).toContain("Sign in to the JiveDrive web app once");
  });
});
