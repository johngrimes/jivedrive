/**
 * A stub OpenID Connect provider standing in for Signet in the e2e
 * harness and the backend tests. It never runs in production.
 *
 * It serves what JiveDrive uses: discovery (optionally with a
 * `display_name`), a JWKS, an authorization
 * endpoint with a minimal sign-in form, and a token endpoint for the
 * authorization code grant with PKCE (S256) and confidential clients. It
 * signs ID and access tokens with a generated test key, shaped like
 * Signet's: ID tokens are addressed to the client, access tokens to the
 * configured audience (the MCP resource URL) with a space-separated
 * `scope` claim.
 *
 * Anyone can sign in as any username: the form asks for a username and an
 * optional subject (defaulting to `stub-<username>`). The tests use the
 * extra hooks to mint tokens directly, to tamper with the next ID token and
 * to rotate the signing key.
 */
import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { jwsAlgorithm } from "./auth/jwt";
import type { JwsAlgorithmName, Jwk } from "./auth/jwt";

/** A client registered with the stub provider. */
export interface StubClient {
  clientId: string;
  /** The client secret; confidential clients only. */
  clientSecret: string;
  /** Exact redirect URIs accepted at the authorization endpoint. */
  redirectUris: string[];
}

/** Options for {@link createStubOidcProvider}. */
export interface StubOidcProviderOptions {
  /** The issuer URL; may carry a path, as Signet's issuers do. */
  issuer: string;
  /** The `aud` of every access token (the MCP resource URL). */
  audience: string;
  clients: StubClient[];
  /**
   * Publish `display_name` in discovery with this value, as is (so tests
   * can publish invalid values too); omitted when undefined.
   */
  displayName?: unknown;
  /** Advertise an `end_session_endpoint` in discovery. */
  endSession?: boolean;
  /** `token_endpoint_auth_methods_supported`; omitted when null. */
  tokenAuthMethods?: string[] | null;
  /** Signing algorithm; defaults to ES384, which Signet uses. */
  algorithm?: JwsAlgorithmName;
  /** Serve `POST /test/access-token` for minting tokens over HTTP (e2e). */
  testEndpoints?: boolean;
  /** Clock in epoch milliseconds; defaults to Date.now. */
  now?: () => number;
}

/** The user an authorization code is issued for. */
export interface StubSubject {
  sub: string;
  username: string;
}

/** A tampering instruction for the next ID token the token endpoint issues. */
export interface IdTokenTamper {
  /** Claims merged over the genuine ones (e.g. a wrong nonce). */
  claims?: Record<string, unknown>;
  /** Sign with a key that is not in the JWKS, under the published kid. */
  foreignKey?: boolean;
}

/** A recorded token endpoint request. */
export interface TokenRequestRecord {
  /** How the client authenticated: `client_secret_basic` or `_post`. */
  authMethod: "client_secret_basic" | "client_secret_post" | "none";
  params: Record<string, string>;
}

/** A running stub provider. */
export interface StubOidcProvider {
  issuer: string;
  /** The Hono app serving the provider (rooted at the issuer's path). */
  app: Hono;
  /** A fetch that routes requests for the issuer's origin to {@link app}. */
  fetch: typeof fetch;
  /** Every token endpoint request, in order. */
  tokenRequests: TokenRequestRecord[];
  /** The current public signing key's id. */
  kid(): string;
  /**
   * Sign arbitrary claims with the provider's key.
   *
   * @param claims - the complete payload
   * @param options - sign with a foreign key or override the header
   * @returns the compact JWS
   */
  signToken(
    claims: Record<string, unknown>,
    options?: { foreignKey?: boolean; header?: Record<string, unknown> },
  ): Promise<string>;
  /**
   * Mint an access token for the audience, like Signet's.
   *
   * @param input - subject, scope and claim overrides
   * @returns the compact JWS
   */
  mintAccessToken(input: {
    sub: string;
    scope?: string;
    clientId?: string;
    claims?: Record<string, unknown>;
  }): Promise<string>;
  /**
   * Issue an authorization code as if the user had signed in.
   *
   * @param input - the authorization request and the signed-in subject
   * @returns the code
   */
  issueCode(input: {
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    nonce?: string;
    scope: string;
    subject: StubSubject;
  }): string;
  /** Tamper with the next ID token the token endpoint issues. */
  tamperNextIdToken(tamper: IdTokenTamper): void;
  /** Replace the signing key with a new one under a new kid. */
  rotateKey(): Promise<void>;
  /** The number of JWKS requests served. */
  jwksRequests(): number;
}

/** A generated signing key pair. */
export interface SigningKey {
  kid: string;
  alg: JwsAlgorithmName;
  privateKey: CryptoKey;
  /** The public key as a JWK carrying kid, alg and use. */
  publicJwk: Jwk & { kid: string; alg: string; use: string };
}

/** A pending authorization code. */
interface PendingCode {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  nonce?: string;
  scope: string;
  subject: StubSubject;
  expiresAt: number;
}

/**
 * Encode bytes or a string as base64url without padding.
 *
 * @param value - bytes or UTF-8 text
 * @returns the base64url text
 */
function base64url(value: Uint8Array | string): string {
  return Buffer.from(value).toString("base64url");
}

/**
 * Generate a signing key pair for an algorithm.
 *
 * @param alg - the JWS algorithm
 * @param kid - the key id to publish
 * @returns the key pair with its public JWK
 */
export async function generateSigningKey(
  alg: JwsAlgorithmName,
  kid: string,
): Promise<SigningKey> {
  const algorithm = jwsAlgorithm(alg);
  if (!algorithm) throw new Error(`Unsupported algorithm ${alg}`);
  const params =
    algorithm.kty === "EC"
      ? algorithm.importParams
      : {
          ...algorithm.importParams,
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
        };
  const pair = (await crypto.subtle.generateKey(params, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const exported = (await crypto.subtle.exportKey(
    "jwk",
    pair.publicKey,
  )) as Jwk;
  const jwk = Object.fromEntries(
    Object.entries(exported).filter(
      ([name]) => name !== "key_ops" && name !== "ext",
    ),
  ) as Jwk;
  return {
    kid,
    alg,
    privateKey: pair.privateKey,
    publicJwk: { ...jwk, kid, alg, use: "sig" },
  };
}

/**
 * Sign a claim set as a compact JWS.
 *
 * @param header - the protected header (alg and kid at least)
 * @param claims - the payload
 * @param privateKey - the signing key
 * @returns the compact JWS
 */
export async function signJwt(
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
  privateKey: CryptoKey,
): Promise<string> {
  const algorithm = jwsAlgorithm(String(header.alg));
  if (!algorithm) throw new Error(`Unsupported algorithm ${header.alg}`);
  const input = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign(
    algorithm.verifyParams,
    privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64url(new Uint8Array(signature))}`;
}

/**
 * The S256 PKCE challenge of a verifier.
 *
 * @param verifier - the code verifier
 * @returns base64url(SHA-256(verifier))
 */
function s256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * Escape text for an HTML attribute or element.
 *
 * @param value - raw text
 * @returns escaped text
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Create a stub OpenID Connect provider.
 *
 * @param options - issuer, audience, clients and behaviour switches
 * @returns the provider, its app and its test hooks
 */
export async function createStubOidcProvider(
  options: StubOidcProviderOptions,
): Promise<StubOidcProvider> {
  const issuer = options.issuer.replace(/\/+$/, "");
  const issuerUrl = new URL(issuer);
  const alg = options.algorithm ?? "ES384";
  const now = options.now ?? Date.now;
  let keyCounter = 1;
  let key = await generateSigningKey(alg, `stub-key-${keyCounter}`);
  const foreign = await generateSigningKey(alg, "foreign");
  const codes = new Map<string, PendingCode>();
  const tokenRequests: TokenRequestRecord[] = [];
  let tamper: IdTokenTamper | null = null;
  let jwksCount = 0;

  const seconds = (): number => Math.floor(now() / 1000);
  const clientById = (id: string): StubClient | undefined =>
    options.clients.find((client) => client.clientId === id);

  const signToken: StubOidcProvider["signToken"] = (claims, signOptions) =>
    signJwt(
      { alg, kid: key.kid, typ: "JWT", ...signOptions?.header },
      claims,
      signOptions?.foreignKey ? foreign.privateKey : key.privateKey,
    );

  const mintAccessToken: StubOidcProvider["mintAccessToken"] = (input) => {
    const iat = seconds();
    return signToken({
      iss: issuer,
      aud: options.audience,
      sub: input.sub,
      exp: iat + 3600,
      iat,
      jti: randomBytes(8).toString("hex"),
      scope: input.scope ?? "drive",
      client_id: input.clientId ?? "hermes",
      ...input.claims,
    });
  };

  const issueCode: StubOidcProvider["issueCode"] = (input) => {
    const code = randomBytes(16).toString("base64url");
    codes.set(code, { ...input, expiresAt: now() + 60_000 });
    return code;
  };

  const base = issuerUrl.pathname === "/" ? "" : issuerUrl.pathname;
  const app = new Hono().basePath(base || "/");

  app.get("/.well-known/openid-configuration", (c) =>
    c.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      ...(options.displayName === undefined
        ? {}
        : { display_name: options.displayName }),
      ...(options.endSession
        ? { end_session_endpoint: `${issuer}/logout` }
        : {}),
      scopes_supported: [
        "openid",
        "profile",
        "email",
        "offline_access",
        "drive",
      ],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: [alg],
      ...(options.tokenAuthMethods === null
        ? {}
        : {
            token_endpoint_auth_methods_supported: options.tokenAuthMethods ?? [
              "client_secret_basic",
              "client_secret_post",
            ],
          }),
      code_challenge_methods_supported: ["S256"],
    }),
  );

  app.get("/jwks", (c) => {
    jwksCount += 1;
    return c.json({ keys: [key.publicJwk] });
  });

  app.get("/authorize", (c) => {
    const q = c.req.query();
    const client = clientById(q.client_id ?? "");
    if (!client || !client.redirectUris.includes(q.redirect_uri ?? "")) {
      return c.text("Unknown client or redirect URI", 400);
    }
    if (
      q.response_type !== "code" ||
      q.code_challenge_method !== "S256" ||
      !q.code_challenge ||
      !q.state
    ) {
      return c.text("Invalid authorization request", 400);
    }
    const hidden = [
      "client_id",
      "redirect_uri",
      "state",
      "nonce",
      "code_challenge",
      "scope",
    ]
      .map(
        (name) =>
          `<input type="hidden" name="${name}" value="${escapeHtml(q[name] ?? "")}">`,
      )
      .join("");
    return c.html(
      `<!doctype html><html><head><title>Stub sign-in</title>` +
        `<meta name="viewport" content="width=device-width, initial-scale=1"></head>` +
        `<body><h1>Stub sign-in</h1><form method="post" action="${base}/authorize">${hidden}` +
        `<p><label>Username <input name="username" autocomplete="off"></label></p>` +
        `<p><label>Subject <input name="subject" autocomplete="off"></label></p>` +
        `<p><button type="submit" name="decision" value="allow">Continue</button> ` +
        `<button type="submit" name="decision" value="deny">Cancel</button></p>` +
        `</form></body></html>`,
    );
  });

  app.post("/authorize", async (c) => {
    const form = (await c.req.parseBody()) as Record<string, string>;
    const client = clientById(form.client_id ?? "");
    const redirectUri = form.redirect_uri ?? "";
    if (!client || !client.redirectUris.includes(redirectUri)) {
      return c.text("Unknown client or redirect URI", 400);
    }
    const target = new URL(redirectUri);
    target.searchParams.set("state", form.state ?? "");
    if (form.decision === "deny") {
      target.searchParams.set("error", "access_denied");
      return c.redirect(target.toString(), 302);
    }
    const username = (form.username ?? "").trim();
    const subject = (form.subject ?? "").trim() || `stub-${username}`;
    const code = issueCode({
      clientId: client.clientId,
      redirectUri,
      codeChallenge: form.code_challenge ?? "",
      nonce: form.nonce || undefined,
      scope: form.scope ?? "",
      subject: { sub: subject, username },
    });
    target.searchParams.set("code", code);
    return c.redirect(target.toString(), 302);
  });

  app.post("/token", async (c) => {
    const params = (await c.req.parseBody()) as Record<string, string>;
    let authMethod: TokenRequestRecord["authMethod"] = "none";
    let clientId = params.client_id ?? "";
    let secret: string | undefined;
    const authorization = c.req.header("authorization") ?? "";
    if (authorization.startsWith("Basic ")) {
      authMethod = "client_secret_basic";
      const decoded = Buffer.from(authorization.slice(6), "base64").toString();
      const colon = decoded.indexOf(":");
      clientId = decodeURIComponent(decoded.slice(0, colon));
      secret = decodeURIComponent(decoded.slice(colon + 1));
    } else if (params.client_secret !== undefined) {
      authMethod = "client_secret_post";
      secret = params.client_secret;
    }
    tokenRequests.push({ authMethod, params });
    const client = clientById(clientId);
    if (!client || secret !== client.clientSecret) {
      return c.json({ error: "invalid_client" }, 401);
    }
    if (params.grant_type !== "authorization_code") {
      return c.json({ error: "unsupported_grant_type" }, 400);
    }
    const pending = codes.get(params.code ?? "");
    codes.delete(params.code ?? "");
    if (
      !pending ||
      pending.expiresAt <= now() ||
      pending.clientId !== client.clientId ||
      pending.redirectUri !== params.redirect_uri ||
      s256(params.code_verifier ?? "") !== pending.codeChallenge
    ) {
      return c.json({ error: "invalid_grant" }, 400);
    }
    const iat = seconds();
    const scopes = pending.scope.split(" ").filter(Boolean);
    const accessToken = await mintAccessToken({
      sub: pending.subject.sub,
      scope: pending.scope,
      clientId: client.clientId,
    });
    const body: Record<string, unknown> = {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 3600,
      scope: pending.scope,
    };
    if (scopes.includes("openid")) {
      const applied = tamper;
      tamper = null;
      body.id_token = await signToken(
        {
          iss: issuer,
          aud: client.clientId,
          sub: pending.subject.sub,
          exp: iat + 3600,
          iat,
          azp: client.clientId,
          ...(pending.nonce === undefined ? {} : { nonce: pending.nonce }),
          ...(scopes.includes("profile")
            ? {
                name: pending.subject.username,
                preferred_username: pending.subject.username,
              }
            : {}),
          ...(scopes.includes("email")
            ? {
                email: `${pending.subject.username}@example.com`,
                email_verified: true,
              }
            : {}),
          ...applied?.claims,
        },
        { foreignKey: applied?.foreignKey },
      );
    }
    return c.json(body, 200);
  });

  if (options.testEndpoints) {
    app.post("/test/access-token", async (c) => {
      const input = await c.req.json<{ sub: string; scope?: string }>();
      return c.json({ access_token: await mintAccessToken(input) });
    });
  }

  const providerFetch = (async (
    input: Request | string | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = new Request(input as string, init);
    const url = new URL(request.url);
    if (url.origin !== issuerUrl.origin) {
      throw new Error(`Stub provider cannot fetch ${url.toString()}`);
    }
    return app.fetch(request);
  }) as typeof fetch;

  return {
    issuer,
    app,
    fetch: providerFetch,
    tokenRequests,
    kid: () => key.kid,
    signToken,
    mintAccessToken,
    issueCode,
    tamperNextIdToken: (next) => {
      tamper = next;
    },
    rotateKey: async () => {
      keyCounter += 1;
      key = await generateSigningKey(alg, `stub-key-${keyCounter}`);
    },
    jwksRequests: () => jwksCount,
  };
}
