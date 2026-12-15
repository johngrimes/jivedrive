/**
 * The web sign-in through Signet (stubbed): `/auth/oidc/login` starts an
 * authorization code flow with PKCE, state and nonce; the callback checks
 * all three, verifies the ID token, links the account and starts the
 * session. Every failure lands back on the SPA with an error code.
 */
import { afterEach, describe, expect, it } from "bun:test";
import type { Database } from "bun:sqlite";
import { pkceS256 } from "../src/auth/oidc";
import { LOGIN_COOKIE_NAME } from "../src/auth/loginState";
import { SESSION_COOKIE_NAME, createSession } from "../src/auth/sessions";
import {
  getSessionByToken,
  getUserById,
  linkUserOidcSubject,
} from "../src/db/repository";
import { createApp } from "../src/server";
import {
  ISSUER,
  REDIRECT_URI,
  config,
  callback,
  cookieValue,
  createOidcTestApp,
  signIn,
  startLogin,
} from "./oidc-test-helpers";

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

/**
 * The SPA error code a callback redirected to, or null on success.
 *
 * @param res - the callback response
 * @returns the error code
 */
function errorCode(res: Response): string | null {
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get("location") ?? "", "http://x");
  return location.searchParams.get("error");
}

describe("GET /auth/oidc/login", () => {
  it("redirects to the authorization endpoint with PKCE, state and nonce", async () => {
    const env = await createOidcTestApp(databases);
    const res = await env.app.request("/auth/oidc/login");
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(
      `${ISSUER}/authorize`,
    );
    const params = location.searchParams;
    expect(params.get("response_type")).toBe("code");
    expect(params.get("client_id")).toBe("jivedrive");
    expect(params.get("redirect_uri")).toBe(REDIRECT_URI);
    expect(params.get("scope")).toBe("openid profile email");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("state")?.length).toBeGreaterThanOrEqual(43);
    expect(params.get("nonce")?.length).toBeGreaterThanOrEqual(43);
    expect(params.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("binds the sign-in to the browser with a short-lived httpOnly cookie", async () => {
    const env = await createOidcTestApp(databases);
    const res = await env.app.request("/auth/oidc/login");
    const header = res.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${LOGIN_COOKIE_NAME}=`));
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Path=/auth/oidc");
    expect(header).toContain("Max-Age=600");
  });

  it("uses fresh state, nonce and verifier for every sign-in", async () => {
    const env = await createOidcTestApp(databases);
    const a = await startLogin(env.app);
    const b = await startLogin(env.app);
    expect(a.loginId).not.toBe(b.loginId);
    for (const name of ["state", "nonce", "code_challenge"]) {
      expect(a.authorize.searchParams.get(name)).not.toBe(
        b.authorize.searchParams.get(name),
      );
    }
  });

  it("sends the browser back with an error when the provider is unreachable", async () => {
    const env = await createOidcTestApp(databases);
    const app = createApp({
      config,
      db: env.db,
      oidcFetch: (async () => {
        throw new Error("connection refused");
      }) as unknown as typeof fetch,
    });
    const res = await app.request("/auth/oidc/login");
    expect(errorCode(res)).toBe("provider_unavailable");
  });
});

describe("GET /auth/oidc/callback", () => {
  it("links the account on first sign-in and starts a session", async () => {
    const env = await createOidcTestApp(databases);
    const res = await signIn(env, { username: "alice", subject: "sub-alice" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/files");
    const token = cookieValue(res, SESSION_COOKIE_NAME);
    expect(token).toBeTruthy();
    expect(getSessionByToken(env.db, token ?? "")?.userId).toBe(env.alice.id);
    expect(getUserById(env.db, env.alice.id)?.oidcSubject).toBe("sub-alice");
    // The login cookie is cleared.
    expect(cookieValue(res, LOGIN_COOKIE_NAME)).toBe("");

    const me = await env.app.request("/auth/me", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });
    expect(((await me.json()) as { user: { username: string } }).user).toEqual(
      expect.objectContaining({ username: "alice" }),
    );
  });

  it("signs a linked user in by subject on later sign-ins", async () => {
    const env = await createOidcTestApp(databases);
    linkUserOidcSubject(env.db, env.alice.id, "sub-alice");
    const res = await signIn(env, {
      username: "alice-renamed-at-signet",
      subject: "sub-alice",
    });
    expect(errorCode(res)).toBeNull();
    const token = cookieValue(res, SESSION_COOKIE_NAME) ?? "";
    expect(getSessionByToken(env.db, token)?.userId).toBe(env.alice.id);
  });

  it("refuses a sign-in with no JiveDrive account", async () => {
    const env = await createOidcTestApp(databases);
    const res = await signIn(env, { username: "mallory" });
    expect(errorCode(res)).toBe("no_account");
    expect(cookieValue(res, SESSION_COOKIE_NAME)).toBeNull();
  });

  it("refuses a username already linked to another subject", async () => {
    const env = await createOidcTestApp(databases);
    linkUserOidcSubject(env.db, env.alice.id, "sub-alice");
    const res = await signIn(env, { username: "alice", subject: "sub-other" });
    expect(errorCode(res)).toBe("no_account");
    expect(getUserById(env.db, env.alice.id)?.oidcSubject).toBe("sub-alice");
  });

  it("refuses a state that does not match the browser's sign-in", async () => {
    const env = await createOidcTestApp(databases);
    const { loginId } = await startLogin(env.app);
    const res = await callback(
      env.app,
      { code: "x", state: "forged" },
      loginId,
    );
    expect(errorCode(res)).toBe("login_expired");
    expect(env.provider.tokenRequests).toHaveLength(0);
  });

  it("refuses a callback without the login cookie", async () => {
    const env = await createOidcTestApp(databases);
    const { authorize } = await startLogin(env.app);
    const res = await callback(env.app, {
      code: "x",
      state: authorize.searchParams.get("state") ?? "",
    });
    expect(errorCode(res)).toBe("login_expired");
  });

  it("refuses a state from another browser's sign-in", async () => {
    const env = await createOidcTestApp(databases);
    const mine = await startLogin(env.app);
    const theirs = await startLogin(env.app);
    const res = await callback(
      env.app,
      { code: "x", state: theirs.authorize.searchParams.get("state") ?? "" },
      mine.loginId,
    );
    expect(errorCode(res)).toBe("login_expired");
  });

  it("uses each sign-in once", async () => {
    const env = await createOidcTestApp(databases);
    const { loginId, authorize } = await startLogin(env.app);
    const params = authorize.searchParams;
    const issue = () =>
      env.provider.issueCode({
        clientId: "jivedrive",
        redirectUri: REDIRECT_URI,
        codeChallenge: params.get("code_challenge") ?? "",
        nonce: params.get("nonce") ?? undefined,
        scope: params.get("scope") ?? "",
        subject: { sub: "stub-alice", username: "alice" },
      });
    const state = params.get("state") ?? "";
    const first = await callback(env.app, { code: issue(), state }, loginId);
    expect(errorCode(first)).toBeNull();
    const replay = await callback(env.app, { code: issue(), state }, loginId);
    expect(errorCode(replay)).toBe("login_expired");
  });

  it("sends the PKCE verifier matching the challenge, and fails when the provider rejects it", async () => {
    const env = await createOidcTestApp(databases);
    // The happy path: the verifier sent to the token endpoint hashes to
    // the challenge sent to the authorization endpoint.
    const { loginId, authorize } = await startLogin(env.app);
    const params = authorize.searchParams;
    const code = env.provider.issueCode({
      clientId: "jivedrive",
      redirectUri: REDIRECT_URI,
      codeChallenge: params.get("code_challenge") ?? "",
      nonce: params.get("nonce") ?? undefined,
      scope: params.get("scope") ?? "",
      subject: { sub: "stub-alice", username: "alice" },
    });
    await callback(
      env.app,
      { code, state: params.get("state") ?? "" },
      loginId,
    );
    const verifier = env.provider.tokenRequests.at(-1)?.params.code_verifier;
    expect(pkceS256(verifier ?? "")).toBe(params.get("code_challenge") ?? "");

    // A code bound to another challenge is refused by the provider.
    const other = await startLogin(env.app);
    const mismatched = env.provider.issueCode({
      clientId: "jivedrive",
      redirectUri: REDIRECT_URI,
      codeChallenge: params.get("code_challenge") ?? "",
      nonce: other.authorize.searchParams.get("nonce") ?? undefined,
      scope: "openid profile email",
      subject: { sub: "stub-alice", username: "alice" },
    });
    const res = await callback(
      env.app,
      {
        code: mismatched,
        state: other.authorize.searchParams.get("state") ?? "",
      },
      other.loginId,
    );
    expect(errorCode(res)).toBe("sign_in_failed");
  });

  it("refuses an ID token with the wrong nonce", async () => {
    const env = await createOidcTestApp(databases);
    env.provider.tamperNextIdToken({ claims: { nonce: "replayed" } });
    expect(errorCode(await signIn(env, { username: "alice" }))).toBe(
      "sign_in_failed",
    );
  });

  it("refuses ID tokens failing signature, issuer, audience or expiry checks", async () => {
    const env = await createOidcTestApp(databases);
    const now = Math.floor(Date.now() / 1000);
    for (const tamper of [
      { foreignKey: true },
      { claims: { iss: "https://evil.example.com" } },
      { claims: { aud: "hermes", azp: "hermes" } },
      { claims: { exp: now - 3600, iat: now - 7200 } },
      { claims: { iat: now + 3600 } },
    ]) {
      env.provider.tamperNextIdToken(tamper);
      const res = await signIn(env, { username: "alice" });
      expect(errorCode(res)).toBe("sign_in_failed");
      expect(cookieValue(res, SESSION_COOKIE_NAME)).toBeNull();
    }
    expect(getUserById(env.db, env.alice.id)?.oidcSubject).toBeNull();
  });

  it("reports a provider error such as a cancelled sign-in", async () => {
    const env = await createOidcTestApp(databases);
    const { loginId, authorize } = await startLogin(env.app);
    const state = authorize.searchParams.get("state") ?? "";
    const res = await callback(
      env.app,
      { error: "access_denied", state },
      loginId,
    );
    expect(errorCode(res)).toBe("sign_in_cancelled");

    const again = await startLogin(env.app);
    const other = await callback(
      env.app,
      {
        error: "server_error",
        state: again.authorize.searchParams.get("state") ?? "",
      },
      again.loginId,
    );
    expect(errorCode(other)).toBe("provider_error");
  });

  it("replaces an existing session rather than reusing it", async () => {
    const env = await createOidcTestApp(databases);
    createSession(env.db, env.bob.id, { token: "old-session" });
    const { loginId, authorize } = await startLogin(env.app);
    const params = authorize.searchParams;
    const code = env.provider.issueCode({
      clientId: "jivedrive",
      redirectUri: REDIRECT_URI,
      codeChallenge: params.get("code_challenge") ?? "",
      nonce: params.get("nonce") ?? undefined,
      scope: params.get("scope") ?? "",
      subject: { sub: "stub-alice", username: "alice" },
    });
    const res = await callback(
      env.app,
      { code, state: params.get("state") ?? "" },
      loginId,
      `${SESSION_COOKIE_NAME}=old-session`,
    );
    expect(errorCode(res)).toBeNull();
    expect(getSessionByToken(env.db, "old-session")).toBeNull();
  });
});

describe("POST /auth/logout", () => {
  it("ends the local session and has no provider logout without an end_session_endpoint", async () => {
    const env = await createOidcTestApp(databases);
    createSession(env.db, env.alice.id, { token: "alice-session" });
    const res = await env.app.request("/auth/logout", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE_NAME}=alice-session` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ endSessionUrl: null });
    expect(getSessionByToken(env.db, "alice-session")).toBeNull();
    expect(cookieValue(res, SESSION_COOKIE_NAME)).toBe("");
  });

  it("returns the provider's end-session URL when it advertises one", async () => {
    const env = await createOidcTestApp(databases, { endSession: true });
    const res = await env.app.request("/auth/logout", { method: "POST" });
    const body = (await res.json()) as { endSessionUrl: string };
    expect(body.endSessionUrl).toStartWith(`${ISSUER}/logout?`);
    expect(new URL(body.endSessionUrl).searchParams.get("client_id")).toBe(
      "jivedrive",
    );
  });
});

describe("removed passkey and invite endpoints", () => {
  it("no longer serves the WebAuthn registration and sign-in routes", async () => {
    const env = await createOidcTestApp(databases);
    for (const path of [
      "/auth/register/options",
      "/auth/register/verify",
      "/auth/login/options",
      "/auth/login/verify",
    ]) {
      const res = await env.app.request(path, { method: "POST" });
      expect(res.status).toBe(404);
    }
  });
});

describe("GET /auth/provider", () => {
  it("returns the provider's display_name from discovery", async () => {
    const env = await createOidcTestApp(databases, {
      displayName: "Grimes Family",
    });
    const res = await env.app.request("/auth/provider");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: "Grimes Family" });
  });

  it("returns a null name when discovery has no display_name", async () => {
    const env = await createOidcTestApp(databases);
    const res = await env.app.request("/auth/provider");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: null });
  });

  it("returns a null name when the display_name is not usable", async () => {
    for (const displayName of [42, "  ", "x".repeat(101)]) {
      const env = await createOidcTestApp(databases, { displayName });
      const res = await env.app.request("/auth/provider");
      expect(await res.json()).toEqual({ name: null });
    }
  });

  it("returns a null name when the provider is unreachable", async () => {
    const env = await createOidcTestApp(databases);
    const app = createApp({
      config,
      db: env.db,
      oidcFetch: (async () => {
        throw new Error("connection refused");
      }) as unknown as typeof fetch,
    });
    const res = await app.request("/auth/provider");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: null });
  });
});
