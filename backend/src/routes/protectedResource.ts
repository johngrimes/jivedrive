/**
 * RFC 9728 protected resource metadata for the MCP endpoint, served at the
 * app root. It tells MCP clients that `/mcp` accepts bearer tokens in the
 * Authorization header from the OpenID provider (Signet), for the `drive`
 * scope. JiveDrive is not an authorization server itself.
 *
 * The metadata is served both at the path-inserted URL RFC 9728 derives
 * from the resource (`/.well-known/oauth-protected-resource/mcp`, the URL
 * the 401 challenge names) and at the bare well-known URL, for clients that
 * look there.
 */
import { Hono } from "hono";
import type { AppConfig } from "../config";
import type { ServerEnv } from "../server";
import { MCP_SCOPE } from "../auth/bearer";

/** Dependencies for {@link protectedResourceRoutes}. */
export interface ProtectedResourceRouteDeps {
  config: AppConfig;
}

/**
 * Build the protected resource metadata document.
 *
 * @param config - application configuration
 * @returns the RFC 9728 metadata
 */
export function buildProtectedResourceMetadata(config: AppConfig) {
  return {
    resource: config.oidc.mcpResource,
    authorization_servers: [config.oidc.issuer],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "JiveDrive",
  };
}

/**
 * Create the metadata routes (mounted at `/`).
 *
 * @param deps - configuration
 * @returns a Hono app serving the two metadata URLs
 */
export function protectedResourceRoutes(
  deps: ProtectedResourceRouteDeps,
): Hono<ServerEnv> {
  const app = new Hono<ServerEnv>();
  const metadata = buildProtectedResourceMetadata(deps.config);
  const path = new URL(deps.config.oidc.mcpResource).pathname.replace(
    /\/+$/,
    "",
  );
  const serve = (c: { json: (body: unknown) => Response }) => c.json(metadata);
  app.get("/.well-known/oauth-protected-resource", serve);
  if (path !== "") {
    app.get(`/.well-known/oauth-protected-resource${path}`, serve);
  }
  return app;
}
