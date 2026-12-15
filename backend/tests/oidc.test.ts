import { describe, expect, it } from "bun:test";
import {
  SIGN_IN_SCOPE,
  chooseTokenEndpointAuthMethod,
  createOidcClient,
  createPkcePair,
  hasScope,
  parseDisplayName,
  pkceS256,
} from "../src/auth/oidc";
import type { OidcError } from "../src/auth/oidc";
import type { OidcConfig } from "../src/config";
import { createStubOidcProvider } from "../src/e2eOidcProvider";
import type { StubOidcProviderOptions } from "../src/e2eOidcProvider";

const ISSUER = "https://auth.example.com/t/gp/e/drive";
const RESOURCE = "https://drive.example.com/mcp";
const REDIRECT_URI = "https://drive.example.com/auth/oidc/callback";

const oidcConfig: OidcConfig = {
  issuer: ISSUER,
  clientId: "jivedrive",
  clientSecret: "s3cret with spaces&symbols",
  redirectUri: REDIRECT_URI,
  mcpResource: RESOURCE,
};

/**
 * A stub provider plus a client wired to it.
 *
 * @param options - provider option overrides
 * @returns the provider and client
 */
async function setup(options: Partial<StubOidcProviderOptions> = {}) {
  const provider = await createStubOidcProvider({
    issuer: ISSUER,
    audience: RESOURCE,
    clients: [
      {
        clientId: "jivedrive",
        clientSecret: oidcConfig.clientSecret,
        redirectUris: [REDIRECT_URI],
      },
    ],
    ...options,
  });
  const client = createOidcClient({
    config: oidcConfig,
    fetch: provider.fetch,
  });
  return { provider, client };
}

/**
 * Run a promise and return its error code, or "ok".
 *
 * @param promise - the operation
 * @returns the error code
 */
async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return (error as OidcError).code ?? "unexpected";
  }
}

describe("PKCE and scope helpers", () => {
  it("creates a high-entropy verifier and its S256 challenge", () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(challenge).toBe(pkceS256(verifier));
    expect(createPkcePair().verifier).not.toBe(verifier);
  });

  it("computes the RFC 7636 S256 example challenge", () => {
    expect(pkceS256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("finds a scope in a space-separated scope claim", () => {
    expect(hasScope("openid drive", "drive")).toBe(true);
    expect(hasScope("drive", "drive")).toBe(true);
    expect(hasScope("drives openid", "drive")).toBe(false);
    expect(hasScope(undefined, "drive")).toBe(false);
    expect(hasScope(["drive"], "drive")).toBe(false);
  });

  it("asks for openid, profile and email at sign-in", () => {
    expect(SIGN_IN_SCOPE).toBe("openid profile email");
  });
});

describe("chooseTokenEndpointAuthMethod", () => {
  it("prefers client_secret_basic, falls back to client_secret_post", () => {
    expect(
      chooseTokenEndpointAuthMethod([
        "private_key_jwt",
        "client_secret_post",
        "client_secret_basic",
      ]),
    ).toBe("client_secret_basic");
    expect(
      chooseTokenEndpointAuthMethod(["private_key_jwt", "client_secret_post"]),
    ).toBe("client_secret_post");
  });

  it("uses the OpenID default (client_secret_basic) when none is advertised", () => {
    expect(chooseTokenEndpointAuthMethod(undefined)).toBe(
      "client_secret_basic",
    );
  });

  it("refuses when no secret-based method is advertised", () => {
    expect(() => chooseTokenEndpointAuthMethod(["private_key_jwt"])).toThrow();
  });
});

describe("discovery", () => {
  it("loads the provider metadata and caches it", async () => {
    let requests = 0;
    const { provider } = await setup();
    const client = createOidcClient({
      config: oidcConfig,
      fetch: (async (input: string, init?: RequestInit) => {
        requests += 1;
        return provider.fetch(input, init);
      }) as typeof fetch,
    });
    const discovery = await client.discovery();
    expect(discovery.issuer).toBe(ISSUER);
    expect(discovery.token_endpoint).toBe(`${ISSUER}/token`);
    await client.discovery();
    expect(requests).toBe(1);
  });

  it("refuses metadata for another issuer", async () => {
    const { provider } = await setup();
    const client = createOidcClient({
      config: { ...oidcConfig, issuer: `${ISSUER}-other` },
      fetch: (async (input: string, init?: RequestInit) =>
        provider.fetch(
          String(input).replace(`${ISSUER}-other`, ISSUER),
          init,
        )) as typeof fetch,
    });
    expect(await codeOf(client.discovery())).toBe("discovery_failed");
  });

  it("reports an unreachable provider and retries on the next call", async () => {
    let fail = true;
    const { provider } = await setup();
    const client = createOidcClient({
      config: oidcConfig,
      fetch: (async (input: string, init?: RequestInit) => {
        if (fail) throw new Error("connection refused");
        return provider.fetch(input, init);
      }) as typeof fetch,
    });
    expect(await codeOf(client.discovery())).toBe("discovery_failed");
    fail = false;
    expect(await codeOf(client.discovery())).toBe("ok");
  });

  it("refuses a provider that does not support S256 PKCE", async () => {
    const client = createOidcClient({
      config: oidcConfig,
      fetch: (async () =>
        Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/jwks`,
          code_challenge_methods_supported: ["plain"],
        })) as unknown as typeof fetch,
    });
    expect(await codeOf(client.discovery())).toBe("discovery_failed");
  });
});

describe("authorizationUrl", () => {
  it("builds a code flow request with PKCE, state and nonce", async () => {
    const { client } = await setup();
    const url = new URL(
      await client.authorizationUrl({
        state: "the-state",
        nonce: "the-nonce",
        codeChallenge: "the-challenge",
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "jivedrive",
      redirect_uri: REDIRECT_URI,
      scope: "openid profile email",
      state: "the-state",
      nonce: "the-nonce",
      code_challenge: "the-challenge",
      code_challenge_method: "S256",
    });
  });
});

describe("exchangeCode", () => {
  it("exchanges a code with client_secret_basic and returns the ID token", async () => {
    const { provider, client } = await setup();
    const { verifier, challenge } = createPkcePair();
    const code = provider.issueCode({
      clientId: "jivedrive",
      redirectUri: REDIRECT_URI,
      codeChallenge: challenge,
      nonce: "n",
      scope: SIGN_IN_SCOPE,
      subject: { sub: "sub-1", username: "alice" },
    });
    const { idToken } = await client.exchangeCode(code, verifier);
    expect(idToken.split(".")).toHaveLength(3);
    const request = provider.tokenRequests.at(-1);
    expect(request?.authMethod).toBe("client_secret_basic");
    expect(request?.params).toMatchObject({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    });
    expect(request?.params).not.toHaveProperty("client_secret");
  });

  it("uses client_secret_post when that is all the provider offers", async () => {
    const { provider, client } = await setup({
      tokenAuthMethods: ["client_secret_post"],
    });
    const { verifier, challenge } = createPkcePair();
    const code = provider.issueCode({
      clientId: "jivedrive",
      redirectUri: REDIRECT_URI,
      codeChallenge: challenge,
      scope: SIGN_IN_SCOPE,
      subject: { sub: "sub-1", username: "alice" },
    });
    await client.exchangeCode(code, verifier);
    expect(provider.tokenRequests.at(-1)?.authMethod).toBe(
      "client_secret_post",
    );
    expect(provider.tokenRequests.at(-1)?.params).toMatchObject({
      client_id: "jivedrive",
      client_secret: oidcConfig.clientSecret,
    });
  });

  it("fails when the PKCE verifier does not match the challenge", async () => {
    const { provider, client } = await setup();
    const code = provider.issueCode({
      clientId: "jivedrive",
      redirectUri: REDIRECT_URI,
      codeChallenge: createPkcePair().challenge,
      scope: SIGN_IN_SCOPE,
      subject: { sub: "sub-1", username: "alice" },
    });
    expect(
      await codeOf(client.exchangeCode(code, createPkcePair().verifier)),
    ).toBe("token_exchange_failed");
  });

  it("fails for an unknown code and for a wrong client secret", async () => {
    const { provider } = await setup();
    const { verifier, challenge } = createPkcePair();
    const code = provider.issueCode({
      clientId: "jivedrive",
      redirectUri: REDIRECT_URI,
      codeChallenge: challenge,
      scope: SIGN_IN_SCOPE,
      subject: { sub: "sub-1", username: "alice" },
    });
    const wrongSecret = createOidcClient({
      config: { ...oidcConfig, clientSecret: "wrong" },
      fetch: provider.fetch,
    });
    expect(await codeOf(wrongSecret.exchangeCode(code, verifier))).toBe(
      "token_exchange_failed",
    );
    const { client } = await setup();
    expect(await codeOf(client.exchangeCode("nope", verifier))).toBe(
      "token_exchange_failed",
    );
  });

  it("fails when the response has no ID token", async () => {
    const { provider, client } = await setup();
    const { verifier, challenge } = createPkcePair();
    const code = provider.issueCode({
      clientId: "jivedrive",
      redirectUri: REDIRECT_URI,
      codeChallenge: challenge,
      scope: "drive",
      subject: { sub: "sub-1", username: "alice" },
    });
    expect(await codeOf(client.exchangeCode(code, verifier))).toBe(
      "token_exchange_failed",
    );
  });
});

describe("verifyIdToken", () => {
  const NOW_S = Math.floor(Date.now() / 1000);

  /** Genuine ID token claims for the jivedrive client. */
  const idClaims = (overrides: Record<string, unknown> = {}) => ({
    iss: ISSUER,
    aud: "jivedrive",
    sub: "sub-1",
    iat: NOW_S,
    exp: NOW_S + 300,
    nonce: "the-nonce",
    preferred_username: "alice",
    ...overrides,
  });

  it("accepts a genuine ID token and returns its claims", async () => {
    const { provider, client } = await setup();
    const claims = await client.verifyIdToken(
      await provider.signToken(idClaims()),
      "the-nonce",
    );
    expect(claims.sub).toBe("sub-1");
    expect(claims.preferred_username).toBe("alice");
  });

  it("refuses a nonce mismatch or a missing nonce", async () => {
    const { provider, client } = await setup();
    for (const nonce of ["other", undefined]) {
      expect(
        await codeOf(
          client.verifyIdToken(
            await provider.signToken(idClaims({ nonce })),
            "the-nonce",
          ),
        ),
      ).toBe("invalid_id_token");
    }
  });

  it("refuses a bad signature, wrong issuer, wrong audience and expiry", async () => {
    const { provider, client } = await setup();
    const bad = [
      await provider.signToken(idClaims(), { foreignKey: true }),
      await provider.signToken(idClaims({ iss: "https://evil.example.com" })),
      await provider.signToken(idClaims({ aud: "hermes" })),
      await provider.signToken(idClaims({ aud: RESOURCE })),
      await provider.signToken(
        idClaims({ iat: NOW_S - 7200, exp: NOW_S - 3600 }),
      ),
      await provider.signToken(idClaims({ iat: undefined })),
      await provider.signToken(idClaims({ sub: "" })),
      "not-a-jwt",
    ];
    for (const token of bad) {
      expect(await codeOf(client.verifyIdToken(token, "the-nonce"))).toBe(
        "invalid_id_token",
      );
    }
  });

  it("checks azp when the token has several audiences", async () => {
    const { provider, client } = await setup();
    expect(
      await codeOf(
        client.verifyIdToken(
          await provider.signToken(
            idClaims({ aud: ["jivedrive", "other"], azp: "other" }),
          ),
          "the-nonce",
        ),
      ),
    ).toBe("invalid_id_token");
    expect(
      await codeOf(
        client.verifyIdToken(
          await provider.signToken(
            idClaims({ aud: ["jivedrive", "other"], azp: "jivedrive" }),
          ),
          "the-nonce",
        ),
      ),
    ).toBe("ok");
  });
});

describe("verifyAccessToken", () => {
  it("accepts an access token for the MCP resource", async () => {
    const { provider, client } = await setup();
    const claims = await client.verifyAccessToken(
      await provider.mintAccessToken({ sub: "sub-1" }),
    );
    expect(claims.sub).toBe("sub-1");
  });

  it("refuses an ID token presented as an access token", async () => {
    const { provider, client } = await setup();
    const now = Math.floor(Date.now() / 1000);
    const idToken = await provider.signToken({
      iss: ISSUER,
      aud: "jivedrive",
      sub: "sub-1",
      iat: now,
      exp: now + 300,
    });
    await expect(client.verifyAccessToken(idToken)).rejects.toThrow();
  });

  it("picks up a rotated signing key", async () => {
    const { provider } = await setup();
    const client = createOidcClient({
      config: oidcConfig,
      fetch: provider.fetch,
      jwksMinRefetchIntervalMs: 0,
    });
    await client.verifyAccessToken(
      await provider.mintAccessToken({ sub: "sub-1" }),
    );
    await provider.rotateKey();
    const claims = await client.verifyAccessToken(
      await provider.mintAccessToken({ sub: "sub-2" }),
    );
    expect(claims.sub).toBe("sub-2");
  });
});

describe("endSessionUrl", () => {
  it("is null when the provider has no end_session_endpoint", async () => {
    const { client } = await setup();
    expect(await client.endSessionUrl()).toBeNull();
  });

  it("points at the end_session_endpoint with the client id", async () => {
    const { client } = await setup({ endSession: true });
    const url = new URL((await client.endSessionUrl()) ?? "");
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/logout`);
    expect(url.searchParams.get("client_id")).toBe("jivedrive");
  });
});

describe("parseDisplayName", () => {
  it("accepts a non-empty string and trims it", () => {
    expect(parseDisplayName("Grimes Family")).toBe("Grimes Family");
    expect(parseDisplayName("  Grimes Family\n")).toBe("Grimes Family");
  });

  it("ignores a missing, non-string, empty or blank value", () => {
    for (const value of [undefined, null, 42, true, ["a"], { en: "a" }]) {
      expect(parseDisplayName(value)).toBeNull();
    }
    expect(parseDisplayName("")).toBeNull();
    expect(parseDisplayName("   ")).toBeNull();
  });

  it("caps the length at 100 characters", () => {
    expect(parseDisplayName("a".repeat(100))).toBe("a".repeat(100));
    expect(parseDisplayName("a".repeat(101))).toBeNull();
    // Counted in characters, not UTF-16 code units.
    expect(parseDisplayName("\u{1F600}".repeat(100))).toBe(
      "\u{1F600}".repeat(100),
    );
  });

  it("ignores a value containing control characters", () => {
    expect(parseDisplayName("Grimes\u0000Family")).toBeNull();
    expect(parseDisplayName("Grimes\nFamily")).toBeNull();
  });
});

describe("providerName", () => {
  it("is the display_name from discovery", async () => {
    const { client } = await setup({ displayName: "  Grimes Family " });
    expect(await client.providerName()).toBe("Grimes Family");
  });

  it("is null when discovery has no usable display_name", async () => {
    for (const displayName of [undefined, 7, "", "x".repeat(101)]) {
      const { client } = await setup({ displayName });
      expect(await client.providerName()).toBeNull();
    }
  });

  it("is null when discovery cannot be loaded, and retries next time", async () => {
    let fail = true;
    const { provider } = await setup({ displayName: "Grimes Family" });
    const client = createOidcClient({
      config: oidcConfig,
      fetch: (async (input: string, init?: RequestInit) => {
        if (fail) throw new Error("connection refused");
        return provider.fetch(input, init);
      }) as typeof fetch,
    });
    expect(await client.providerName()).toBeNull();
    fail = false;
    expect(await client.providerName()).toBe("Grimes Family");
  });
});
