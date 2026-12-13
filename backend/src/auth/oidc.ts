/**
 * The OpenID Connect relying party: JiveDrive's side of the web sign-in
 * with its OpenID provider (Signet), and verification of the access tokens
 * that provider issues for `/mcp`.
 *
 * Discovery is loaded lazily from `<issuer>/.well-known/openid-configuration`
 * and cached; a failed load is not cached, so the next sign-in retries. The
 * provider's keys come from its `jwks_uri` through the cached key source in
 * `jwt.ts`.
 *
 * The provider's name for the sign-in page comes from discovery's
 * `display_name` (OpenID Federation 1.0 section 5.2.2, registered in the
 * IANA OAuth Authorization Server Metadata registry). OpenID Connect
 * Discovery itself has no name field, so a provider may not publish one.
 *
 * The web sign-in is the authorization code flow with PKCE (S256), `state`
 * and `nonce`, as a confidential client authenticating to the token
 * endpoint with its secret (`client_secret_basic`, or `client_secret_post`
 * when that is all the provider offers).
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { OidcConfig } from "../config";
import { createJwksCache, verifyJwt } from "./jwt";
import type { JwtClaims } from "./jwt";

/** The scopes requested at sign-in. */
export const SIGN_IN_SCOPE = "openid profile email";

/** The provider metadata JiveDrive uses. */
export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
  code_challenge_methods_supported?: string[];
  /** A human-readable name for the provider (unvalidated). */
  display_name?: unknown;
}

/** The longest provider display name JiveDrive will show, in characters. */
export const DISPLAY_NAME_MAX_LENGTH = 100;

/** The claims of a verified ID token. */
export type IdTokenClaims = JwtClaims & {
  sub: string;
  preferred_username?: unknown;
};

/** Why an OpenID Connect operation failed. */
export type OidcErrorCode =
  "discovery_failed" | "token_exchange_failed" | "invalid_id_token";

/** An error raised by the OpenID Connect client. */
export type OidcError = Error & { code: OidcErrorCode };

/** The token endpoint authentication methods JiveDrive can use. */
export type TokenEndpointAuthMethod =
  "client_secret_basic" | "client_secret_post";

/** Options for {@link createOidcClient}. */
export interface OidcClientOptions {
  config: OidcConfig;
  /** Replacement fetch (tests); defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Clock in epoch milliseconds; defaults to Date.now. */
  now?: () => number;
  /** How long discovery is cached (default 1 hour). */
  discoveryTtlMs?: number;
  /** Minimum time between JWKS refetches for unknown kids (default 60 s). */
  jwksMinRefetchIntervalMs?: number;
}

/** JiveDrive's OpenID Connect client. */
export interface OidcClient {
  /**
   * Load (or return the cached) provider metadata.
   *
   * @returns the discovery document
   * @throws {OidcError} `discovery_failed`
   */
  discovery(): Promise<OidcDiscovery>;
  /**
   * Build the authorization request URL for a sign-in.
   *
   * @param request - the state, nonce and PKCE challenge of this sign-in
   * @returns the URL to redirect the browser to
   * @throws {OidcError} `discovery_failed`
   */
  authorizationUrl(request: {
    state: string;
    nonce: string;
    codeChallenge: string;
  }): Promise<string>;
  /**
   * Exchange an authorization code for tokens at the token endpoint.
   *
   * @param code - the code from the callback
   * @param codeVerifier - the PKCE verifier of this sign-in
   * @returns the (unverified) ID token
   * @throws {OidcError} `token_exchange_failed` or `discovery_failed`
   */
  exchangeCode(
    code: string,
    codeVerifier: string,
  ): Promise<{ idToken: string }>;
  /**
   * Verify an ID token: signature, issuer, audience (this client), expiry,
   * issue time, nonce, a non-empty subject, and `azp` when present or when
   * there are several audiences.
   *
   * @param idToken - the compact JWS
   * @param nonce - the nonce sent with this sign-in
   * @returns the verified claims
   * @throws {OidcError} `invalid_id_token`
   */
  verifyIdToken(idToken: string, nonce: string): Promise<IdTokenClaims>;
  /**
   * Verify an access token for the MCP resource: signature, issuer,
   * audience (the MCP resource URL), expiry and not-before. Scope and
   * subject are left to the caller.
   *
   * @param token - the bearer token
   * @returns the verified claims
   * @throws {JwtError} describing the failed check
   */
  verifyAccessToken(token: string): Promise<JwtClaims>;
  /**
   * The provider's logout URL, when it advertises one.
   *
   * @returns the end-session URL, or null
   */
  endSessionUrl(): Promise<string | null>;
  /**
   * The provider's display name for the sign-in page, from discovery's
   * `display_name`. Never fails: a provider that cannot be reached, or
   * publishes no usable name, gives null.
   *
   * @returns the name, or null
   */
  providerName(): Promise<string | null>;
}

/**
 * Create an {@link OidcError}.
 *
 * @param code - what failed
 * @param message - a description for logs
 * @returns the error
 */
function oidcError(code: OidcErrorCode, message: string): OidcError {
  return Object.assign(new Error(message), { code });
}

/**
 * Generate an unguessable random value (256 bits, base64url).
 *
 * @returns the value
 */
export function randomValue(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * The S256 PKCE challenge of a verifier (RFC 7636).
 *
 * @param verifier - the code verifier
 * @returns base64url(SHA-256(verifier))
 */
export function pkceS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * Create a PKCE verifier (43 base64url characters) and its S256 challenge.
 *
 * @returns the verifier and challenge
 */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomValue();
  return { verifier, challenge: pkceS256(verifier) };
}

/**
 * Whether a space-separated `scope` claim contains a scope.
 *
 * @param scopeClaim - the claim value
 * @param scope - the scope to look for
 * @returns true when the claim is a string listing the scope
 */
export function hasScope(scopeClaim: unknown, scope: string): boolean {
  return (
    typeof scopeClaim === "string" && scopeClaim.split(" ").includes(scope)
  );
}

/**
 * Compare two strings in constant time (via SHA-256 digests of equal
 * length).
 *
 * @param a - first string
 * @param b - second string
 * @returns true when they are equal
 */
export function constantTimeEquals(a: string, b: string): boolean {
  return timingSafeEqual(
    createHash("sha256").update(a).digest(),
    createHash("sha256").update(b).digest(),
  );
}

/**
 * Validate a provider's `display_name`: a string that, once trimmed, is
 * non-empty, at most {@link DISPLAY_NAME_MAX_LENGTH} characters and free of
 * control characters. Anything else is ignored.
 *
 * @param value - the `display_name` from discovery
 * @returns the trimmed name, or null when it is not usable
 */
export function parseDisplayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (name === "" || [...name].length > DISPLAY_NAME_MAX_LENGTH) return null;
  if (/\p{Cc}/u.test(name)) return null;
  return name;
}

/**
 * Choose how to authenticate to the token endpoint from the methods the
 * provider advertises. OpenID Connect Discovery defaults to
 * `client_secret_basic` when the list is absent.
 *
 * @param supported - `token_endpoint_auth_methods_supported`
 * @returns the method to use
 * @throws {Error} when neither secret-based method is supported
 */
export function chooseTokenEndpointAuthMethod(
  supported: string[] | undefined,
): TokenEndpointAuthMethod {
  if (supported === undefined) return "client_secret_basic";
  if (supported.includes("client_secret_basic")) return "client_secret_basic";
  if (supported.includes("client_secret_post")) return "client_secret_post";
  throw new Error(
    "The OpenID provider supports neither client_secret_basic nor client_secret_post",
  );
}

/**
 * Check a discovery document has what JiveDrive needs.
 *
 * @param body - the parsed document
 * @param issuer - the configured issuer
 * @returns the document
 * @throws {Error} describing the first problem
 */
function validateDiscovery(body: unknown, issuer: string): OidcDiscovery {
  if (typeof body !== "object" || body === null) {
    throw new Error("Discovery document is not a JSON object");
  }
  const doc = body as Record<string, unknown>;
  if (doc.issuer !== issuer) {
    throw new Error(
      `Discovery issuer ${String(doc.issuer)} does not match ${issuer}`,
    );
  }
  for (const field of [
    "authorization_endpoint",
    "token_endpoint",
    "jwks_uri",
  ]) {
    if (typeof doc[field] !== "string") {
      throw new Error(`Discovery document has no ${field}`);
    }
  }
  const methods = doc.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes("S256")) {
    throw new Error("The OpenID provider does not support S256 PKCE");
  }
  return doc as unknown as OidcDiscovery;
}

/**
 * Create the OpenID Connect client for a configuration.
 *
 * @param options - configuration, fetch, clock and cache timing
 * @returns the client
 */
export function createOidcClient(options: OidcClientOptions): OidcClient {
  const { config } = options;
  const fetchFn = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const discoveryTtlMs = options.discoveryTtlMs ?? 60 * 60 * 1000;
  let cached: { value: OidcDiscovery; at: number } | null = null;
  let inflight: Promise<OidcDiscovery> | null = null;

  const loadDiscovery = async (): Promise<OidcDiscovery> => {
    const url = `${config.issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
    try {
      const response = await fetchFn(url, {
        headers: { accept: "application/json" },
      });
      if (!response.ok) {
        throw new Error(`Discovery failed with status ${response.status}`);
      }
      const value = validateDiscovery(await response.json(), config.issuer);
      cached = { value, at: now() };
      return value;
    } catch (error) {
      console.error("OpenID Connect discovery failed:", error);
      throw oidcError("discovery_failed", (error as Error).message);
    }
  };

  const discovery = async (): Promise<OidcDiscovery> => {
    if (cached && now() - cached.at < discoveryTtlMs) return cached.value;
    if (!inflight) {
      inflight = loadDiscovery().finally(() => {
        inflight = null;
      });
    }
    return inflight;
  };

  const keys = createJwksCache({
    jwksUri: async () => (await discovery()).jwks_uri,
    fetch: fetchFn,
    now,
    minRefetchIntervalMs: options.jwksMinRefetchIntervalMs,
  });

  return {
    discovery,

    async authorizationUrl(request) {
      const url = new URL((await discovery()).authorization_endpoint);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("redirect_uri", config.redirectUri);
      url.searchParams.set("scope", SIGN_IN_SCOPE);
      url.searchParams.set("state", request.state);
      url.searchParams.set("nonce", request.nonce);
      url.searchParams.set("code_challenge", request.codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      return url.toString();
    },

    async exchangeCode(code, codeVerifier) {
      const doc = await discovery();
      let method: TokenEndpointAuthMethod;
      try {
        method = chooseTokenEndpointAuthMethod(
          doc.token_endpoint_auth_methods_supported,
        );
      } catch (error) {
        throw oidcError("token_exchange_failed", (error as Error).message);
      }
      const body = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: config.redirectUri,
        code_verifier: codeVerifier,
      });
      const headers: Record<string, string> = {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      };
      if (method === "client_secret_basic") {
        // RFC 6749 section 2.3.1: form-encode both parts before base64.
        const credentials = `${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`;
        headers.authorization = `Basic ${Buffer.from(credentials).toString("base64")}`;
      } else {
        body.set("client_id", config.clientId);
        body.set("client_secret", config.clientSecret);
      }
      let response: Response;
      try {
        response = await fetchFn(doc.token_endpoint, {
          method: "POST",
          headers,
          body: body.toString(),
        });
      } catch (error) {
        throw oidcError("token_exchange_failed", (error as Error).message);
      }
      const result = (await response.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (!response.ok) {
        throw oidcError(
          "token_exchange_failed",
          `Token endpoint returned ${response.status}: ${String(result.error)}`,
        );
      }
      if (typeof result.id_token !== "string") {
        throw oidcError(
          "token_exchange_failed",
          "Token response has no id_token",
        );
      }
      return { idToken: result.id_token };
    },

    async verifyIdToken(idToken, nonce) {
      let claims: JwtClaims;
      try {
        claims = await verifyJwt(idToken, {
          keys,
          issuer: config.issuer,
          audience: config.clientId,
          now,
          requireIat: true,
        });
      } catch (error) {
        throw oidcError("invalid_id_token", (error as Error).message);
      }
      const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      const azp = claims.azp;
      if (
        (azp !== undefined || audiences.length > 1) &&
        azp !== config.clientId
      ) {
        throw oidcError("invalid_id_token", "ID token azp does not match");
      }
      if (
        typeof claims.nonce !== "string" ||
        !constantTimeEquals(claims.nonce, nonce)
      ) {
        throw oidcError("invalid_id_token", "ID token nonce does not match");
      }
      if (typeof claims.sub !== "string" || claims.sub === "") {
        throw oidcError("invalid_id_token", "ID token has no subject");
      }
      return claims as IdTokenClaims;
    },

    verifyAccessToken(token) {
      return verifyJwt(token, {
        keys,
        issuer: config.issuer,
        audience: config.mcpResource,
        now,
      });
    },

    async endSessionUrl() {
      let doc: OidcDiscovery;
      try {
        doc = await discovery();
      } catch {
        return null;
      }
      if (typeof doc.end_session_endpoint !== "string") return null;
      const url = new URL(doc.end_session_endpoint);
      url.searchParams.set("client_id", config.clientId);
      return url.toString();
    },

    async providerName() {
      try {
        return parseDisplayName((await discovery()).display_name);
      } catch {
        return null;
      }
    },
  };
}
