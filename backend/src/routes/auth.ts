/**
 * Auth routes, mounted under /auth: the web sign-in through the OpenID
 * provider (Signet), the provider's display name, logout and the current
 * user.
 *
 * `GET /oidc/login` starts an authorization code flow with PKCE (S256),
 * `state` and `nonce`, bound to the browser by a short-lived cookie (see
 * `auth/loginState.ts`). `GET /oidc/callback` takes that login once,
 * checks the returned `state`, exchanges the code at the token endpoint
 * with the client secret, verifies the ID token, links the account (see
 * `auth/linking.ts`) and starts the usual session cookie.
 *
 * Every failure redirects to the SPA's sign-in page with an `error` code
 * the page turns into a visible message, and never starts a session:
 *
 * - `provider_unavailable`: discovery failed (Signet unreachable)
 * - `login_expired`: no login for this browser, or the state differs
 * - `sign_in_cancelled`: the user cancelled at the provider
 * - `provider_error`: the provider returned any other error
 * - `sign_in_failed`: the code exchange or ID token verification failed
 * - `no_account`: no JiveDrive account for this sign-in
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { Database } from "bun:sqlite";
import type { AppConfig } from "../config";
import {
  clearSessionCookie,
  createSession,
  destroySession,
  SESSION_COOKIE_NAME,
  sessionCookie,
  validateSession,
} from "../auth/sessions";
import { getUserById } from "../db/repository";
import type { User } from "../db/repository";
import { constantTimeEquals } from "../auth/oidc";
import type { OidcClient } from "../auth/oidc";
import {
  LOGIN_COOKIE_NAME,
  clearLoginCookie,
  loginCookie,
} from "../auth/loginState";
import type { LoginStateStore } from "../auth/loginState";
import { resolveSignInUser } from "../auth/linking";
import type { ServerEnv } from "../server";

/** Dependencies for {@link authRoutes}. */
export interface AuthRouteDeps {
  config: AppConfig;
  db: Database;
  oidc: OidcClient;
  loginStates: LoginStateStore;
}

/** The user shape returned by the API (contract `User` schema). */
export interface ApiUser {
  id: string;
  username: string;
  bucket: string;
  prefix: string;
  isAdmin: boolean;
}

/** The error codes a failed sign-in redirects to the SPA with. */
export type SignInErrorCode =
  | "provider_unavailable"
  | "login_expired"
  | "sign_in_cancelled"
  | "provider_error"
  | "sign_in_failed"
  | "no_account";

/** Where a successful sign-in lands. */
const SIGNED_IN_PATH = "/files";

/** The secret-free user shape sent to clients. */
function toApiUser(user: User): ApiUser {
  return {
    id: user.id,
    username: user.username,
    bucket: user.bucket,
    prefix: user.prefix,
    isAdmin: user.isAdmin,
  };
}

/**
 * Redirect to the SPA's sign-in page with an error code.
 *
 * @param c - Hono context
 * @param code - the error code
 * @returns a 302 response
 */
function failSignIn(c: Context<ServerEnv>, code: SignInErrorCode): Response {
  return c.redirect(`/?error=${code}`, 302);
}

/**
 * Create the auth route module mounted under /auth.
 *
 * @param deps - configuration, database, OIDC client and login store
 * @returns a Hono app with the auth routes
 */
export function authRoutes(deps: AuthRouteDeps): Hono<ServerEnv> {
  const { config, db, oidc, loginStates } = deps;
  const secure = config.nodeEnv === "production";
  const app = new Hono<ServerEnv>();

  app.get("/oidc/login", async (c) => {
    const { id, login } = loginStates.create();
    let location: string;
    try {
      location = await oidc.authorizationUrl({
        state: login.state,
        nonce: login.nonce,
        codeChallenge: login.codeChallenge,
      });
    } catch {
      loginStates.take(id);
      return failSignIn(c, "provider_unavailable");
    }
    c.header("Set-Cookie", loginCookie(id, { secure }));
    return c.redirect(location, 302);
  });

  app.get("/oidc/callback", async (c) => {
    // The login is single-use whatever happens next.
    c.header("Set-Cookie", clearLoginCookie({ secure }), { append: true });
    const loginId = getCookie(c, LOGIN_COOKIE_NAME);
    const login = loginId ? loginStates.take(loginId) : null;
    const state = c.req.query("state");
    if (
      !login ||
      typeof state !== "string" ||
      !constantTimeEquals(state, login.state)
    ) {
      return failSignIn(c, "login_expired");
    }

    const error = c.req.query("error");
    if (error !== undefined) {
      return failSignIn(
        c,
        error === "access_denied" ? "sign_in_cancelled" : "provider_error",
      );
    }
    const code = c.req.query("code");
    if (!code) return failSignIn(c, "provider_error");

    let identity;
    try {
      const { idToken } = await oidc.exchangeCode(code, login.codeVerifier);
      identity = await oidc.verifyIdToken(idToken, login.nonce);
    } catch (err) {
      console.error("Sign-in failed:", (err as Error).message);
      return failSignIn(c, "sign_in_failed");
    }

    const resolved = resolveSignInUser(db, identity);
    if (!resolved.ok) return failSignIn(c, "no_account");

    // A fresh session for every sign-in: never carry an old one over.
    const previous = getCookie(c, SESSION_COOKIE_NAME);
    if (previous) destroySession(db, previous);
    const { token } = createSession(db, resolved.user.id, {
      ttlDays: config.sessionTtlDays,
    });
    c.header(
      "Set-Cookie",
      sessionCookie(token, {
        secure,
        maxAgeSeconds: config.sessionTtlDays * 24 * 60 * 60,
      }),
      { append: true },
    );
    return c.redirect(SIGNED_IN_PATH, 302);
  });

  // The provider's name for the sign-in page, from its discovery
  // `display_name`. Public, and never an error: null when the provider
  // publishes no usable name or cannot be reached.
  app.get("/provider", async (c) =>
    c.json({ name: await oidc.providerName() }, 200),
  );

  // Ends the local session. When the provider advertises an
  // end_session_endpoint, its URL is returned for the SPA to visit so the
  // provider session ends too; otherwise endSessionUrl is null.
  app.post("/logout", async (c) => {
    const token = getCookie(c, SESSION_COOKIE_NAME);
    if (token) destroySession(db, token);
    c.header("Set-Cookie", clearSessionCookie({ secure }));
    return c.json({ endSessionUrl: await oidc.endSessionUrl() }, 200);
  });

  app.get("/me", (c) => {
    const token = getCookie(c, SESSION_COOKIE_NAME);
    if (!token) return c.json({ user: null }, 200);
    const session = validateSession(
      db,
      token,
      undefined,
      config.sessionIdleDays,
    );
    if (!session) return c.json({ user: null }, 200);
    const user = getUserById(db, session.userId);
    return c.json({ user: user ? toApiUser(user) : null }, 200);
  });

  return app;
}
