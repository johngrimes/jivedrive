/**
 * JSON Web Token verification against a remote JSON Web Key Set, using
 * WebCrypto only (no JOSE dependency).
 *
 * JiveDrive verifies two kinds of token from its OpenID provider (Signet):
 * ID tokens at the end of the web sign-in, and access tokens presented to
 * `/mcp`. Both are compact JWS with an asymmetric signature (Signet signs
 * with ES384). Only the asymmetric JWS algorithms are accepted: `none` and
 * the HMAC algorithms are always refused, so a token can never be "signed"
 * with a public key or with no key at all.
 *
 * The key set is cached. A token whose `kid` is not in the cache triggers
 * a refetch, rate-limited so a stream of tokens with made-up key ids cannot
 * turn into a stream of requests to the provider.
 */

/** A JSON Web Key as published in a JWKS. */
export interface Jwk {
  kty: string;
  kid?: string;
  alg?: string;
  use?: string;
  crv?: string;
  [member: string]: unknown;
}

/** The protected header of a JWS. */
export interface JwtHeader {
  alg: string;
  kid?: string;
  typ?: string;
  [member: string]: unknown;
}

/** The claims of a JWT. Registered claims are typed loosely on purpose:
 * they come from the network and are checked before use. */
export type JwtClaims = Record<string, unknown> & {
  iss?: unknown;
  sub?: unknown;
  aud?: unknown;
  exp?: unknown;
  nbf?: unknown;
  iat?: unknown;
};

/** A decoded (not yet verified) compact JWS. */
export interface DecodedJwt {
  header: JwtHeader;
  payload: JwtClaims;
  /** The bytes the signature covers: `<header>.<payload>`. */
  signingInput: Uint8Array<ArrayBuffer>;
  signature: Uint8Array<ArrayBuffer>;
}

/** Why a token was refused. */
export type JwtErrorCode =
  | "malformed"
  | "unsupported_alg"
  | "unknown_key"
  | "bad_signature"
  | "wrong_issuer"
  | "wrong_audience"
  | "expired"
  | "not_yet_valid"
  | "missing_claim";

/** An error raised when a token fails verification. */
export type JwtError = Error & { code: JwtErrorCode };

/** The names of the supported JWS algorithms. */
export type JwsAlgorithmName =
  | "ES256"
  | "ES384"
  | "ES512"
  | "RS256"
  | "RS384"
  | "RS512"
  | "PS256"
  | "PS384"
  | "PS512";

/** How a JWS algorithm maps onto WebCrypto. */
export interface JwsAlgorithm {
  name: JwsAlgorithmName;
  /** The JWK key type the algorithm needs. */
  kty: "EC" | "RSA";
  /** The curve, for ECDSA. */
  crv?: string;
  /** Parameters for `importKey` (and `generateKey` in the tests). */
  importParams: { name: string; namedCurve?: string; hash?: string };
  /** Parameters for `verify` (and `sign`). */
  verifyParams: { name: string; hash?: string; saltLength?: number };
}

const EC = (
  name: JwsAlgorithmName,
  crv: string,
  hash: string,
): JwsAlgorithm => ({
  name,
  kty: "EC",
  crv,
  importParams: { name: "ECDSA", namedCurve: crv },
  verifyParams: { name: "ECDSA", hash },
});

const RSA = (name: JwsAlgorithmName, hash: string): JwsAlgorithm => ({
  name,
  kty: "RSA",
  importParams: { name: "RSASSA-PKCS1-v1_5", hash },
  verifyParams: { name: "RSASSA-PKCS1-v1_5" },
});

const PSS = (
  name: JwsAlgorithmName,
  hash: string,
  saltLength: number,
): JwsAlgorithm => ({
  name,
  kty: "RSA",
  importParams: { name: "RSA-PSS", hash },
  verifyParams: { name: "RSA-PSS", saltLength },
});

const ALGORITHMS: Record<JwsAlgorithmName, JwsAlgorithm> = {
  ES256: EC("ES256", "P-256", "SHA-256"),
  ES384: EC("ES384", "P-384", "SHA-384"),
  ES512: EC("ES512", "P-521", "SHA-512"),
  RS256: RSA("RS256", "SHA-256"),
  RS384: RSA("RS384", "SHA-384"),
  RS512: RSA("RS512", "SHA-512"),
  PS256: PSS("PS256", "SHA-256", 32),
  PS384: PSS("PS384", "SHA-384", 48),
  PS512: PSS("PS512", "SHA-512", 64),
};

/**
 * Look up a supported JWS algorithm by its `alg` name.
 *
 * @param alg - the `alg` header value
 * @returns the algorithm, or null for `none`, HMAC and anything unknown
 */
export function jwsAlgorithm(alg: string): JwsAlgorithm | null {
  return Object.hasOwn(ALGORITHMS, alg)
    ? ALGORITHMS[alg as JwsAlgorithmName]
    : null;
}

/**
 * Create a {@link JwtError}.
 *
 * @param code - why the token was refused
 * @param message - a description for logs
 * @returns the error
 */
export function jwtError(code: JwtErrorCode, message: string): JwtError {
  return Object.assign(new Error(message), { code });
}

const BASE64URL = /^[A-Za-z0-9_-]*$/;

/**
 * Decode one base64url segment to bytes.
 *
 * @param segment - base64url text without padding
 * @returns the bytes
 * @throws {JwtError} `malformed` when the text is not base64url
 */
function decodeSegment(segment: string): Uint8Array<ArrayBuffer> {
  if (!BASE64URL.test(segment)) {
    throw jwtError("malformed", "Token segment is not base64url");
  }
  return new Uint8Array(Buffer.from(segment, "base64url"));
}

/**
 * Decode a base64url segment holding a JSON object.
 *
 * @param segment - base64url text
 * @param label - what the segment is, for the error message
 * @returns the parsed object
 * @throws {JwtError} `malformed` when it is not a JSON object
 */
function decodeJsonSegment(
  segment: string,
  label: string,
): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(decodeSegment(segment)));
  } catch {
    throw jwtError("malformed", `Token ${label} is not JSON`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw jwtError("malformed", `Token ${label} is not a JSON object`);
  }
  return value as Record<string, unknown>;
}

/**
 * Split and decode a compact JWS without verifying it.
 *
 * @param token - the compact JWS (`header.payload.signature`)
 * @returns the decoded parts
 * @throws {JwtError} `malformed` when the token is not a compact JWS with
 *   JSON header and payload and a string `alg`
 */
export function decodeJwt(token: string): DecodedJwt {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw jwtError("malformed", "Token is not a compact JWS");
  }
  const [headerPart, payloadPart, signaturePart] = parts as [
    string,
    string,
    string,
  ];
  const header = decodeJsonSegment(headerPart, "header");
  if (typeof header.alg !== "string") {
    throw jwtError("malformed", "Token header has no alg");
  }
  return {
    header: header as JwtHeader,
    payload: decodeJsonSegment(payloadPart, "payload") as JwtClaims,
    signingInput: new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    signature: decodeSegment(signaturePart),
  };
}

/** A source of verification keys, by key id and algorithm. */
export interface JwksSource {
  /**
   * Find the key to verify a token with.
   *
   * @param kid - the token's `kid`, if any
   * @param alg - the token's `alg`
   * @returns the key, or null when no published key matches
   * @throws {Error} when the key set cannot be loaded at all
   */
  getKey(kid: string | undefined, alg: string): Promise<CryptoKey | null>;
}

/** Options for {@link createJwksCache}. */
export interface JwksCacheOptions {
  /** The JWKS URL, or a function resolving it (e.g. from discovery). */
  jwksUri: string | (() => Promise<string>);
  /** Replacement fetch (tests); defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Clock in epoch milliseconds; defaults to Date.now. */
  now?: () => number;
  /** Minimum time between fetches triggered by unknown kids (default 60 s). */
  minRefetchIntervalMs?: number;
  /** How long a fetched key set is used before refreshing (default 1 h). */
  maxAgeMs?: number;
}

/**
 * Whether a published key can verify tokens with an algorithm.
 *
 * @param jwk - the published key
 * @param algorithm - the token's algorithm
 * @returns true when the key type, curve, `alg` and `use` all fit
 */
function keyFits(jwk: Jwk, algorithm: JwsAlgorithm): boolean {
  if (jwk.use !== undefined && jwk.use !== "sig") return false;
  if (jwk.alg !== undefined && jwk.alg !== algorithm.name) return false;
  if (jwk.kty !== algorithm.kty) return false;
  return algorithm.crv === undefined || jwk.crv === algorithm.crv;
}

/**
 * Create a cached JWKS key source. Keys are fetched on first use, refreshed
 * after `maxAgeMs`, and refetched when a token names an unknown `kid` (at
 * most once per `minRefetchIntervalMs`). A failed refresh keeps the keys
 * already held.
 *
 * @param options - JWKS location, fetch, clock and timing
 * @returns the key source
 */
export function createJwksCache(options: JwksCacheOptions): JwksSource {
  const fetchFn = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const minRefetchIntervalMs = options.minRefetchIntervalMs ?? 60_000;
  const maxAgeMs = options.maxAgeMs ?? 60 * 60 * 1000;
  let keys: Jwk[] | null = null;
  let fetchedAt = 0;
  let lastAttemptAt = Number.NEGATIVE_INFINITY;
  let inflight: Promise<void> | null = null;
  const imported = new Map<Jwk, Map<string, Promise<CryptoKey>>>();

  const load = async (): Promise<void> => {
    lastAttemptAt = now();
    const uri =
      typeof options.jwksUri === "string"
        ? options.jwksUri
        : await options.jwksUri();
    const response = await fetchFn(uri, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`JWKS request failed with status ${response.status}`);
    }
    const body = (await response.json()) as { keys?: unknown };
    if (!Array.isArray(body.keys)) {
      throw new Error("JWKS response has no keys array");
    }
    keys = body.keys.filter(
      (key): key is Jwk =>
        typeof key === "object" &&
        key !== null &&
        typeof (key as Jwk).kty === "string",
    );
    fetchedAt = now();
    imported.clear();
  };

  /** Fetch the key set, sharing one request between concurrent callers. */
  const refresh = async (): Promise<void> => {
    if (!inflight) {
      inflight = load().finally(() => {
        inflight = null;
      });
    }
    await inflight;
  };

  /** Find a published key for a kid and algorithm in the cached set. */
  const find = (
    kid: string | undefined,
    algorithm: JwsAlgorithm,
  ): Jwk | null => {
    const candidates = (keys ?? []).filter((jwk) => keyFits(jwk, algorithm));
    if (kid !== undefined) {
      return candidates.find((jwk) => jwk.kid === kid) ?? null;
    }
    // A token without a kid is only unambiguous against a single key.
    return candidates.length === 1 ? (candidates[0] ?? null) : null;
  };

  /** Import a published key once per algorithm. */
  const importKey = (jwk: Jwk, algorithm: JwsAlgorithm): Promise<CryptoKey> => {
    let byAlg = imported.get(jwk);
    if (!byAlg) {
      byAlg = new Map();
      imported.set(jwk, byAlg);
    }
    let key = byAlg.get(algorithm.name);
    if (!key) {
      // Only the key material: kid, alg and use were checked above, and
      // key_ops could contradict the "verify" usage requested here.
      const material = Object.fromEntries(
        Object.entries(jwk).filter(
          ([name]) => !["kid", "alg", "use", "key_ops"].includes(name),
        ),
      );
      key = crypto.subtle.importKey(
        "jwk",
        // The material is a JWK from the network; importKey validates it.
        material as never,
        algorithm.importParams,
        false,
        ["verify"],
      );
      byAlg.set(algorithm.name, key);
    }
    return key;
  };

  return {
    async getKey(kid, alg) {
      const algorithm = jwsAlgorithm(alg);
      if (!algorithm) return null;
      if (keys === null) {
        await refresh();
      } else if (now() - fetchedAt >= maxAgeMs) {
        try {
          await refresh();
        } catch (error) {
          // Keep verifying with the keys already held; the next lookup
          // retries the refresh.
          console.error("JWKS refresh failed:", error);
        }
      }
      let jwk = find(kid, algorithm);
      if (!jwk && now() - lastAttemptAt >= minRefetchIntervalMs) {
        try {
          await refresh();
        } catch (error) {
          console.error("JWKS refetch failed:", error);
        }
        jwk = find(kid, algorithm);
      }
      if (!jwk) return null;
      try {
        return await importKey(jwk, algorithm);
      } catch {
        return null;
      }
    },
  };
}

/** Options for {@link verifyJwt}. */
export interface VerifyJwtOptions {
  /** Where to find the verification key. */
  keys: JwksSource;
  /** The exact expected `iss`. */
  issuer: string;
  /** The audience that must appear in `aud`. */
  audience: string;
  /** Clock in epoch milliseconds; defaults to Date.now. */
  now?: () => number;
  /** Allowed clock difference in seconds for exp, nbf and iat (default 60). */
  clockSkewSeconds?: number;
  /** Require an `iat` that is not in the future (ID tokens). */
  requireIat?: boolean;
}

/**
 * Verify a compact JWS: the algorithm is a supported asymmetric one, the
 * signature checks out against a published key, `iss` equals the issuer,
 * `aud` contains the audience, `exp` has not passed and `nbf` (when
 * present) has, each with the clock skew allowance.
 *
 * @param token - the compact JWS
 * @param options - keys, expected issuer and audience, clock
 * @returns the verified claims
 * @throws {JwtError} describing the first check that failed
 */
export async function verifyJwt(
  token: string,
  options: VerifyJwtOptions,
): Promise<JwtClaims> {
  const decoded = decodeJwt(token);
  const algorithm = jwsAlgorithm(decoded.header.alg);
  if (!algorithm) {
    throw jwtError(
      "unsupported_alg",
      `Unsupported token algorithm ${decoded.header.alg}`,
    );
  }
  const kid =
    typeof decoded.header.kid === "string" ? decoded.header.kid : undefined;
  const key = await options.keys.getKey(kid, algorithm.name);
  if (!key) {
    throw jwtError("unknown_key", `No published key for kid ${kid}`);
  }
  const valid = await crypto.subtle
    .verify(
      algorithm.verifyParams,
      key,
      decoded.signature,
      decoded.signingInput,
    )
    .catch(() => false);
  if (!valid) throw jwtError("bad_signature", "Token signature is invalid");

  const claims = decoded.payload;
  if (claims.iss !== options.issuer) {
    throw jwtError("wrong_issuer", "Token issuer does not match");
  }
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(options.audience)) {
    throw jwtError("wrong_audience", "Token audience does not match");
  }
  const nowSeconds = (options.now ?? Date.now)() / 1000;
  const skew = options.clockSkewSeconds ?? 60;
  if (typeof claims.exp !== "number") {
    throw jwtError("missing_claim", "Token has no exp");
  }
  if (nowSeconds >= claims.exp + skew) {
    throw jwtError("expired", "Token has expired");
  }
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== "number") {
      throw jwtError("malformed", "Token nbf is not a number");
    }
    if (nowSeconds < claims.nbf - skew) {
      throw jwtError("not_yet_valid", "Token is not valid yet");
    }
  }
  if (options.requireIat) {
    if (typeof claims.iat !== "number") {
      throw jwtError("missing_claim", "Token has no iat");
    }
    if (claims.iat > nowSeconds + skew) {
      throw jwtError("not_yet_valid", "Token was issued in the future");
    }
  }
  return claims;
}
