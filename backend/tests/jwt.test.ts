import { describe, expect, it } from "bun:test";
import {
  createJwksCache,
  decodeJwt,
  jwsAlgorithm,
  verifyJwt,
} from "../src/auth/jwt";
import type { JwksSource, JwtError } from "../src/auth/jwt";
import { generateSigningKey, signJwt } from "../src/e2eOidcProvider";
import type { SigningKey } from "../src/e2eOidcProvider";

const ISSUER = "https://auth.example.com/t/gp/e/drive";
const AUDIENCE = "https://drive.example.com/mcp";
const NOW = Date.parse("2026-12-13T00:00:00.000Z");
const NOW_S = NOW / 1000;

/** A JWKS source serving fixed keys, as the real cache would. */
function staticKeys(...keys: SigningKey[]): JwksSource {
  return createJwksCache({
    jwksUri: "https://auth.example.com/jwks",
    fetch: (async () =>
      Response.json({
        keys: keys.map((k) => k.publicJwk),
      })) as unknown as typeof fetch,
  });
}

/** Claims of a valid token at {@link NOW}. */
function validClaims(): Record<string, unknown> {
  return {
    iss: ISSUER,
    aud: AUDIENCE,
    sub: "user-1",
    iat: NOW_S - 10,
    exp: NOW_S + 3600,
    scope: "drive",
  };
}

/**
 * Sign claims with a key under its own kid.
 *
 * @param key - signing key
 * @param claims - payload
 * @param header - header overrides
 * @returns the compact JWS
 */
function sign(
  key: SigningKey,
  claims: Record<string, unknown>,
  header: Record<string, unknown> = {},
): Promise<string> {
  return signJwt(
    { alg: key.alg, kid: key.kid, typ: "JWT", ...header },
    claims,
    key.privateKey,
  );
}

/**
 * Verify and return the error code, or "ok" when verification passes.
 *
 * @param token - the token to verify
 * @param keys - the key source
 * @param overrides - verification option overrides
 * @returns the error code or "ok"
 */
async function outcome(
  token: string,
  keys: JwksSource,
  overrides: Partial<Parameters<typeof verifyJwt>[1]> = {},
): Promise<string> {
  try {
    await verifyJwt(token, {
      keys,
      issuer: ISSUER,
      audience: AUDIENCE,
      now: () => NOW,
      ...overrides,
    });
    return "ok";
  } catch (error) {
    return (error as JwtError).code ?? "unexpected";
  }
}

describe("jwsAlgorithm", () => {
  it("supports the asymmetric JWS algorithms only", () => {
    for (const alg of ["ES256", "ES384", "ES512", "RS256", "PS256"]) {
      expect(jwsAlgorithm(alg)).not.toBeNull();
    }
    for (const alg of ["none", "HS256", "HS384", "", "es384"]) {
      expect(jwsAlgorithm(alg)).toBeNull();
    }
  });
});

describe("decodeJwt", () => {
  it("decodes the header and payload of a compact JWS", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const decoded = decodeJwt(await sign(key, { sub: "x" }));
    expect(decoded.header).toEqual({ alg: "ES384", kid: "k1", typ: "JWT" });
    expect(decoded.payload).toEqual({ sub: "x" });
  });

  it("rejects malformed tokens", () => {
    for (const token of [
      "",
      "a.b",
      "a.b.c.d",
      "!!!.e30.sig",
      `${btoa('"x"')}.e30.sig`,
      `${Buffer.from('{"alg":"ES384"}').toString("base64url")}.bm90IGpzb24.sig`,
    ]) {
      expect(() => decodeJwt(token)).toThrow();
    }
  });
});

describe("verifyJwt", () => {
  it("accepts a valid ES384 token and returns its claims", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const claims = await verifyJwt(await sign(key, validClaims()), {
      keys: staticKeys(key),
      issuer: ISSUER,
      audience: AUDIENCE,
      now: () => NOW,
    });
    expect(claims.sub).toBe("user-1");
  });

  it("accepts ES256, RS256 and PS256 tokens", async () => {
    for (const alg of ["ES256", "RS256", "PS256"] as const) {
      const key = await generateSigningKey(alg, `k-${alg}`);
      expect(
        await outcome(await sign(key, validClaims()), staticKeys(key)),
      ).toBe("ok");
    }
  });

  it("refuses a token signed by a key that is not in the JWKS", async () => {
    const published = await generateSigningKey("ES384", "k1");
    const attacker = await generateSigningKey("ES384", "k1");
    const token = await sign(attacker, validClaims());
    expect(await outcome(token, staticKeys(published))).toBe("bad_signature");
  });

  it("refuses a token whose payload was altered after signing", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const [header, , signature] = (await sign(key, validClaims())).split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...validClaims(), sub: "admin" }),
    ).toString("base64url");
    expect(
      await outcome(`${header}.${forged}.${signature}`, staticKeys(key)),
    ).toBe("bad_signature");
  });

  it("refuses unsigned and symmetric tokens", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const payload = Buffer.from(JSON.stringify(validClaims())).toString(
      "base64url",
    );
    for (const alg of ["none", "HS256"]) {
      const header = Buffer.from(JSON.stringify({ alg, kid: "k1" })).toString(
        "base64url",
      );
      expect(await outcome(`${header}.${payload}.`, staticKeys(key))).toBe(
        "unsupported_alg",
      );
    }
  });

  it("refuses a token whose header alg does not match the key", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const token = await sign(key, validClaims(), { alg: "ES256" });
    expect(await outcome(token, staticKeys(key))).toBe("unknown_key");
  });

  it("refuses a token with an unknown kid", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const token = await sign(key, validClaims(), { kid: "nope" });
    expect(await outcome(token, staticKeys(key))).toBe("unknown_key");
  });

  it("refuses a wrong issuer", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const token = await sign(key, {
      ...validClaims(),
      iss: "https://evil.example.com",
    });
    expect(await outcome(token, staticKeys(key))).toBe("wrong_issuer");
  });

  it("refuses a wrong audience and accepts the audience in an array", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const keys = staticKeys(key);
    expect(
      await outcome(
        await sign(key, { ...validClaims(), aud: "jivedrive" }),
        keys,
      ),
    ).toBe("wrong_audience");
    expect(
      await outcome(
        await sign(key, { ...validClaims(), aud: ["other", AUDIENCE] }),
        keys,
      ),
    ).toBe("ok");
    expect(
      await outcome(
        await sign(key, { ...validClaims(), aud: undefined }),
        keys,
      ),
    ).toBe("wrong_audience");
  });

  it("refuses an expired token, allowing the clock skew", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const keys = staticKeys(key);
    const at = (exp: number) => sign(key, { ...validClaims(), exp });
    expect(await outcome(await at(NOW_S - 30), keys)).toBe("ok");
    expect(await outcome(await at(NOW_S - 61), keys)).toBe("expired");
    expect(
      await outcome(await at(NOW_S - 30), keys, { clockSkewSeconds: 0 }),
    ).toBe("expired");
  });

  it("refuses a token without an exp claim", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const token = await sign(key, { ...validClaims(), exp: undefined });
    expect(await outcome(token, staticKeys(key))).toBe("missing_claim");
  });

  it("refuses a token that is not valid yet, allowing the clock skew", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const keys = staticKeys(key);
    const at = (nbf: number) => sign(key, { ...validClaims(), nbf });
    expect(await outcome(await at(NOW_S + 30), keys)).toBe("ok");
    expect(await outcome(await at(NOW_S + 120), keys)).toBe("not_yet_valid");
  });

  it("requires a plausible iat when asked to", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const keys = staticKeys(key);
    expect(
      await outcome(
        await sign(key, { ...validClaims(), iat: undefined }),
        keys,
        { requireIat: true },
      ),
    ).toBe("missing_claim");
    expect(
      await outcome(
        await sign(key, { ...validClaims(), iat: NOW_S + 600 }),
        keys,
        { requireIat: true },
      ),
    ).toBe("not_yet_valid");
  });
});

describe("createJwksCache", () => {
  /** A JWKS endpoint whose keys can be swapped, counting fetches. */
  function endpoint(initial: SigningKey[]) {
    const state = { keys: initial, fetches: 0, fail: false };
    const fetchFn = (async () => {
      state.fetches += 1;
      if (state.fail) return new Response("down", { status: 503 });
      return Response.json({ keys: state.keys.map((k) => k.publicJwk) });
    }) as unknown as typeof fetch;
    return { state, fetchFn };
  }

  it("fetches the JWKS once and serves later lookups from the cache", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const { state, fetchFn } = endpoint([key]);
    const cache = createJwksCache({
      jwksUri: "https://x/jwks",
      fetch: fetchFn,
    });
    expect(await cache.getKey("k1", "ES384")).not.toBeNull();
    expect(await cache.getKey("k1", "ES384")).not.toBeNull();
    expect(state.fetches).toBe(1);
  });

  it("refetches on an unknown kid so a rotated key is picked up", async () => {
    const oldKey = await generateSigningKey("ES384", "k1");
    const newKey = await generateSigningKey("ES384", "k2");
    const { state, fetchFn } = endpoint([oldKey]);
    let clock = NOW;
    const cache = createJwksCache({
      jwksUri: "https://x/jwks",
      fetch: fetchFn,
      now: () => clock,
    });
    expect(await cache.getKey("k1", "ES384")).not.toBeNull();
    state.keys = [oldKey, newKey];
    clock += 61_000;
    expect(await cache.getKey("k2", "ES384")).not.toBeNull();
    expect(state.fetches).toBe(2);
  });

  it("rate-limits refetches for unknown kids", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const { state, fetchFn } = endpoint([key]);
    let clock = NOW;
    const cache = createJwksCache({
      jwksUri: "https://x/jwks",
      fetch: fetchFn,
      now: () => clock,
      minRefetchIntervalMs: 30_000,
    });
    await cache.getKey("k1", "ES384");
    for (let i = 0; i < 5; i++) {
      expect(await cache.getKey(`unknown-${i}`, "ES384")).toBeNull();
    }
    expect(state.fetches).toBe(1);
    clock += 30_000;
    expect(await cache.getKey("unknown-x", "ES384")).toBeNull();
    expect(state.fetches).toBe(2);
  });

  it("refreshes the keys once they are older than the maximum age", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const { state, fetchFn } = endpoint([key]);
    let clock = NOW;
    const cache = createJwksCache({
      jwksUri: "https://x/jwks",
      fetch: fetchFn,
      now: () => clock,
      maxAgeMs: 60_000,
    });
    await cache.getKey("k1", "ES384");
    clock += 60_001;
    await cache.getKey("k1", "ES384");
    expect(state.fetches).toBe(2);
  });

  it("keeps serving cached keys when a refresh fails", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const { state, fetchFn } = endpoint([key]);
    let clock = NOW;
    const cache = createJwksCache({
      jwksUri: "https://x/jwks",
      fetch: fetchFn,
      now: () => clock,
      maxAgeMs: 60_000,
    });
    await cache.getKey("k1", "ES384");
    state.fail = true;
    clock += 60_001;
    expect(await cache.getKey("k1", "ES384")).not.toBeNull();
  });

  it("throws when the JWKS cannot be loaded at all", async () => {
    const { state, fetchFn } = endpoint([]);
    state.fail = true;
    const cache = createJwksCache({
      jwksUri: "https://x/jwks",
      fetch: fetchFn,
    });
    await expect(cache.getKey("k1", "ES384")).rejects.toThrow();
  });

  it("resolves the JWKS URL lazily", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const { fetchFn } = endpoint([key]);
    let resolved = 0;
    const cache = createJwksCache({
      jwksUri: async () => {
        resolved += 1;
        return "https://x/jwks";
      },
      fetch: fetchFn,
    });
    expect(resolved).toBe(0);
    expect(await cache.getKey("k1", "ES384")).not.toBeNull();
    expect(resolved).toBe(1);
  });

  it("ignores keys meant for encryption", async () => {
    const key = await generateSigningKey("ES384", "k1");
    const fetchFn = (async () =>
      Response.json({
        keys: [{ ...key.publicJwk, use: "enc" }],
      })) as unknown as typeof fetch;
    const cache = createJwksCache({
      jwksUri: "https://x/jwks",
      fetch: fetchFn,
    });
    expect(await cache.getKey("k1", "ES384")).toBeNull();
  });
});
