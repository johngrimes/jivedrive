/**
 * Bearer-token authentication for the MCP endpoint, as an OAuth resource
 * server for the OpenID provider (Signet).
 *
 * The access token is a JWT the provider signed for the MCP resource: it
 * is verified against the provider's keys (signature, issuer, audience =
 * the MCP resource URL, expiry and not-before; see `oidc.ts`), must carry
 * the `drive` scope, and its subject must be linked to a JiveDrive user
 * (linking happens at the user's first web sign-in).
 *
 * - No bearer token, or an invalid one: 401 with the RFC 9728 challenge
 *   pointing at the protected resource metadata (plus
 *   `error="invalid_token"` when a token was presented).
 * - No `drive` scope: 403 with `error="insufficient_scope"` (RFC 6750).
 * - A subject no user is linked to: 403 asking the user to sign in to the
 *   web app once first.
 */
import type { Context, MiddlewareHandler } from "hono";
import type { Database } from "bun:sqlite";
import type { AppConfig } from "../config";
import type { ServerEnv } from "../server";
import { getUserByOidcSubject } from "../db/repository";
import { hasScope } from "./oidc";
import type { JwtClaims } from "./jwt";

/** The scope an access token needs to use `/mcp`. */
export const MCP_SCOPE = "drive";

/** `Authorization: Bearer <token>`, scheme case-insensitive. */
const BEARER_PATTERN = /^Bearer[ ]+(\S+)\s*$/i;

/** Dependencies for {@link requireBearer}. */
export interface RequireBearerDeps {
  db: Database;
  config: AppConfig;
  /**
   * Verify an access token's signature, issuer, audience and lifetime.
   *
   * @throws {Error} when the token is not valid
   */
  verifyAccessToken: (token: string) => Promise<JwtClaims>;
}

/**
 * The RFC 9728 protected resource metadata URL for a resource: the
 * well-known path inserted between the resource's origin and its path.
 *
 * @param resource - the resource URL, e.g. https://drive.example.com/mcp
 * @returns e.g. https://drive.example.com/.well-known/oauth-protected-resource/mcp
 */
export function protectedResourceMetadataUrl(resource: string): string {
  const url = new URL(resource);
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}/.well-known/oauth-protected-resource${path}`;
}

/**
 * Build the `WWW-Authenticate` challenge for a refused MCP request.
 *
 * @param resource - the MCP resource URL
 * @param error - the RFC 6750 error code, if any
 * @returns the header value
 */
export function bearerChallenge(
  resource: string,
  error?: "invalid_token" | "insufficient_scope",
): string {
  const metadata = `resource_metadata="${protectedResourceMetadataUrl(resource)}"`;
  if (error === "insufficient_scope") {
    return `Bearer error="insufficient_scope", scope="${MCP_SCOPE}", ${metadata}`;
  }
  if (error === "invalid_token") {
    return `Bearer error="invalid_token", ${metadata}`;
  }
  return `Bearer ${metadata}`;
}

/**
 * Middleware: authenticates `Authorization: Bearer <token>` and sets
 * c.set("user", user) to the user linked to the token's subject.
 *
 * @param deps - database, configuration and token verifier
 * @returns a Hono middleware handler
 */
export function requireBearer(
  deps: RequireBearerDeps,
): MiddlewareHandler<ServerEnv> {
  const resource = deps.config.oidc.mcpResource;

  const unauthorized = (
    c: Context<ServerEnv>,
    message: string,
    invalidToken: boolean,
  ): Response => {
    c.header(
      "WWW-Authenticate",
      bearerChallenge(resource, invalidToken ? "invalid_token" : undefined),
    );
    return c.json({ error: message, code: "unauthorized" }, 401);
  };

  return async (c, next) => {
    const match = BEARER_PATTERN.exec(c.req.header("authorization") ?? "");
    if (!match) return unauthorized(c, "Missing bearer token", false);

    let claims: JwtClaims;
    try {
      claims = await deps.verifyAccessToken(match[1] ?? "");
    } catch {
      return unauthorized(c, "Invalid or expired access token", true);
    }
    if (typeof claims.sub !== "string" || claims.sub === "") {
      return unauthorized(c, "Access token has no subject", true);
    }
    if (!hasScope(claims.scope, MCP_SCOPE)) {
      c.header(
        "WWW-Authenticate",
        bearerChallenge(resource, "insufficient_scope"),
      );
      return c.json(
        {
          error: `The access token does not grant the "${MCP_SCOPE}" scope`,
          code: "insufficient_scope",
        },
        403,
      );
    }
    const user = getUserByOidcSubject(deps.db, claims.sub);
    if (!user) {
      return c.json(
        {
          error:
            "No JiveDrive account is linked to this sign-in yet. Sign in to the JiveDrive web app once first, then try again.",
          code: "account_not_linked",
        },
        403,
      );
    }
    c.set("user", user);
    await next();
  };
}
