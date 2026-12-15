/**
 * Shared fixtures for the OpenID Connect sign-in and MCP bearer tests: a
 * complete config, a stub provider standing in for Signet, an app wired
 * to it over a fresh in-memory database, and a helper that walks the web
 * sign-in through the real routes.
 */
import type { Database } from "bun:sqlite";
import { fileURLToPath } from "node:url";
import type { Hono } from "hono";
import { migrateFromDir, openDatabase } from "../src/db/migrate";
import { createUser } from "../src/db/repository";
import type { User } from "../src/db/repository";
import { createApp } from "../src/server";
import type { ServerEnv } from "../src/server";
import type { AppConfig } from "../src/config";
import { createStubOidcProvider } from "../src/e2eOidcProvider";
import type {
  StubOidcProvider,
  StubOidcProviderOptions,
} from "../src/e2eOidcProvider";
import { LOGIN_COOKIE_NAME } from "../src/auth/loginState";

/** The real migrations directory. */
export const migrationsDir = fileURLToPath(
  new URL("../migrations", import.meta.url),
);

/** The app's public origin in these tests. */
export const ORIGIN = "https://drive.example.com";

/** The stub provider's issuer (with a path, like Signet's). */
export const ISSUER = "https://auth.example.com/t/gp/e/drive";

/** The MCP resource URL (every access token's audience). */
export const RESOURCE = `${ORIGIN}/mcp`;

/** The registered redirect URI. */
export const REDIRECT_URI = `${ORIGIN}/auth/oidc/callback`;

/** The web client's secret. */
export const CLIENT_SECRET = "test-client-secret";

/** A complete test configuration with generous rate limits. */
export const config: AppConfig = {
  nodeEnv: "test",
  port: 3000,
  dbPath: ":memory:",
  migrationsDir,
  sessionTtlDays: 30,
  sessionIdleDays: 7,
  searchScanIntervalSeconds: 3600,
  searchIndexMaxBytes: 10485760,
  rateLimit: {
    shareLinksPerMinute: 60,
    shareLinksBurst: 30,
    authPerMinute: 10000,
    authBurst: 10000,
    filesPerMinute: 10000,
    filesBurst: 10000,
    trustProxy: false,
  },
  s3: {
    endpoint: "https://s3.example.test",
    region: "gra",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "secret",
  },
  bootstrapAdmin: {
    username: null,
    bucket: null,
    prefix: "",
    isAdmin: true,
  },
  publicOrigin: ORIGIN,
  oidc: {
    issuer: ISSUER,
    clientId: "jivedrive",
    clientSecret: CLIENT_SECRET,
    redirectUri: REDIRECT_URI,
    mcpResource: RESOURCE,
  },
  ovh: null,
};

/** An app under test with its provider, database and seeded users. */
export interface OidcTestApp {
  app: Hono<ServerEnv>;
  db: Database;
  provider: StubOidcProvider;
  alice: User;
  bob: User;
}

/**
 * Create a stub provider and an app wired to it over a fresh, migrated
 * in-memory database holding alice and bob (neither linked yet).
 *
 * @param databases - list that collects the db for closing in afterEach
 * @param options - provider option overrides
 * @returns the app, provider, db and users
 */
export async function createOidcTestApp(
  databases: Database[],
  options: Partial<StubOidcProviderOptions> = {},
): Promise<OidcTestApp> {
  const provider = await createStubOidcProvider({
    issuer: ISSUER,
    audience: RESOURCE,
    clients: [
      {
        clientId: "jivedrive",
        clientSecret: CLIENT_SECRET,
        redirectUris: [REDIRECT_URI],
      },
    ],
    ...options,
  });
  const db = openDatabase(":memory:");
  migrateFromDir(db, migrationsDir);
  databases.push(db);
  const alice = createUser(db, {
    username: "alice",
    bucket: "jivedrive-test",
    prefix: "users/alice/",
  });
  const bob = createUser(db, {
    username: "bob",
    bucket: "jivedrive-test",
    prefix: "users/bob/",
  });
  const app = createApp({ config, db, oidcFetch: provider.fetch });
  return { app, db, provider, alice, bob };
}

/**
 * Read one cookie's value from a response's Set-Cookie headers.
 *
 * @param res - the response
 * @param name - cookie name
 * @returns the value, or null when the cookie is not set
 */
export function cookieValue(res: Response, name: string): string | null {
  for (const header of res.headers.getSetCookie()) {
    const [pair] = header.split(";");
    const eq = (pair ?? "").indexOf("=");
    if (pair?.slice(0, eq) === name) return pair.slice(eq + 1);
  }
  return null;
}

/** A sign-in started with `GET /auth/oidc/login`. */
export interface StartedLogin {
  /** The login cookie value. */
  loginId: string;
  /** The authorization request the browser was sent to. */
  authorize: URL;
}

/**
 * Start a sign-in.
 *
 * @param app - the app under test
 * @returns the login cookie and the authorization URL
 */
export async function startLogin(app: Hono<ServerEnv>): Promise<StartedLogin> {
  const res = await app.request("/auth/oidc/login");
  const loginId = cookieValue(res, LOGIN_COOKIE_NAME);
  const location = res.headers.get("location");
  if (res.status !== 302 || !loginId || !location) {
    throw new Error(`Login did not redirect (status ${res.status})`);
  }
  return { loginId, authorize: new URL(location) };
}

/**
 * Call the callback with a login cookie and query parameters.
 *
 * @param app - the app under test
 * @param query - callback query parameters
 * @param loginId - the login cookie value, if any
 * @param extraCookie - another cookie to send (e.g. an old session)
 * @returns the response
 */
export function callback(
  app: Hono<ServerEnv>,
  query: Record<string, string>,
  loginId?: string,
  extraCookie?: string,
): Promise<Response> {
  const cookies = [
    ...(loginId ? [`${LOGIN_COOKIE_NAME}=${loginId}`] : []),
    ...(extraCookie ? [extraCookie] : []),
  ];
  return Promise.resolve(
    app.request(`/auth/oidc/callback?${new URLSearchParams(query)}`, {
      headers: cookies.length > 0 ? { cookie: cookies.join("; ") } : {},
    }),
  );
}

/**
 * Walk a whole sign-in: start it, have the stub provider issue a code for
 * the given user (as if they had signed in there), and call back.
 *
 * @param env - the app and provider
 * @param who - the username the provider reports and an optional subject
 * @returns the callback response
 */
export async function signIn(
  env: Pick<OidcTestApp, "app" | "provider">,
  who: { username: string; subject?: string },
): Promise<Response> {
  const { loginId, authorize } = await startLogin(env.app);
  const params = authorize.searchParams;
  const code = env.provider.issueCode({
    clientId: params.get("client_id") ?? "",
    redirectUri: params.get("redirect_uri") ?? "",
    codeChallenge: params.get("code_challenge") ?? "",
    nonce: params.get("nonce") ?? undefined,
    scope: params.get("scope") ?? "",
    subject: {
      sub: who.subject ?? `stub-${who.username}`,
      username: who.username,
    },
  });
  return callback(env.app, { code, state: params.get("state") ?? "" }, loginId);
}
