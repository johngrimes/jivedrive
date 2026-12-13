import { resolve } from "node:path";

/**
 * Environment configuration for JiveDrive. All variables use the
 * `JIVEDRIVE_` prefix; `NODE_ENV` is read unprefixed.
 */
export interface S3Config {
  /** OVHcloud Object Storage S3 endpoint URL, e.g. https://s3.gra.io.cloud.ovh.net. */
  endpoint: string;
  /** OVHcloud region, e.g. "gra". */
  region: string;
  /** S3 access key id. */
  accessKeyId: string;
  /** S3 secret access key. */
  secretAccessKey: string;
}

/** Bootstrap admin account provisioned at startup (optional). */
export interface BootstrapAdminConfig {
  username: string | null;
  bucket: string | null;
  /** Normalised prefix, always ending with "/", possibly empty. */
  prefix: string;
  /** Whether the bootstrap account is created as an admin (default true). */
  isAdmin: boolean;
}

/**
 * OpenID Connect settings: the provider (Signet) that signs users in to
 * the web app and issues the access tokens `/mcp` accepts.
 */
export interface OidcConfig {
  /** The issuer URL; discovery lives at `<issuer>/.well-known/openid-configuration`. */
  issuer: string;
  /** JiveDrive's client id for the web sign-in (a confidential client). */
  clientId: string;
  /** The client secret, sent to the token endpoint. */
  clientSecret: string;
  /** The registered redirect URI, ending in `/auth/oidc/callback`. */
  redirectUri: string;
  /** The MCP resource URL: the `aud` every MCP access token must carry. */
  mcpResource: string;
}

/**
 * OVHcloud API access used to issue prefix-scoped S3 keys for rclone sync.
 * Null in {@link AppConfig} when the feature is disabled.
 */
export interface OvhConfig {
  /** API base URL without a trailing slash, e.g. https://ca.api.ovh.com/1.0. */
  endpoint: string;
  applicationKey: string;
  applicationSecret: string;
  consumerKey: string;
  /** Public Cloud project that owns the Object Storage users. */
  projectId: string;
}

/** OVH API endpoint aliases accepted by `JIVEDRIVE_OVH_ENDPOINT`. */
const OVH_ENDPOINT_ALIASES: Record<string, string> = {
  "ovh-eu": "https://eu.api.ovh.com/1.0",
  "ovh-ca": "https://ca.api.ovh.com/1.0",
  "ovh-us": "https://api.us.ovhcloud.com/1.0",
};

/** The OVH variables, all of which must be set to enable rclone sync. */
const OVH_VARIABLES = [
  "JIVEDRIVE_OVH_ENDPOINT",
  "JIVEDRIVE_OVH_APPLICATION_KEY",
  "JIVEDRIVE_OVH_APPLICATION_SECRET",
  "JIVEDRIVE_OVH_CONSUMER_KEY",
  "JIVEDRIVE_OVH_PROJECT_ID",
] as const;

/**
 * Parse the optional OVH settings: all unset (or empty) disables rclone
 * sync; a partial set is an error listing the missing variables.
 */
function parseOvhConfig(
  env: Record<string, string | undefined>,
  errors: string[],
): OvhConfig | null {
  const missing = OVH_VARIABLES.filter((name) => !env[name]);
  if (missing.length === OVH_VARIABLES.length) return null;
  if (missing.length > 0) {
    errors.push(
      `rclone sync needs every OVH variable or none; missing: ${missing.join(", ")}`,
    );
    return null;
  }
  const rawEndpoint = env.JIVEDRIVE_OVH_ENDPOINT as string;
  let endpoint = OVH_ENDPOINT_ALIASES[rawEndpoint];
  if (endpoint === undefined) {
    let protocol = "";
    try {
      protocol = new URL(rawEndpoint).protocol;
    } catch {
      // Reported below as neither an alias nor a URL.
    }
    if (protocol !== "http:" && protocol !== "https:") {
      errors.push(
        `JIVEDRIVE_OVH_ENDPOINT must be ovh-eu, ovh-ca, ovh-us or an http(s) URL, got "${rawEndpoint}"`,
      );
      return null;
    }
    endpoint = rawEndpoint.replace(/\/+$/, "");
  }
  return {
    endpoint,
    applicationKey: env.JIVEDRIVE_OVH_APPLICATION_KEY as string,
    applicationSecret: env.JIVEDRIVE_OVH_APPLICATION_SECRET as string,
    consumerKey: env.JIVEDRIVE_OVH_CONSUMER_KEY as string,
    projectId: env.JIVEDRIVE_OVH_PROJECT_ID as string,
  };
}

/**
 * Parse an http(s) URL setting, pushing an error when it is missing, not a
 * URL, not http(s), or (in production) not https.
 *
 * @param env - environment variable map
 * @param name - variable name
 * @param isProduction - whether https is required
 * @param errors - collected validation problems
 * @returns the parsed URL, or null when invalid
 */
function parseUrlSetting(
  env: Record<string, string | undefined>,
  name: string,
  isProduction: boolean,
  errors: string[],
): URL | null {
  const raw = env[name];
  if (!raw) {
    errors.push(`${name} must be set`);
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    errors.push(`${name} must be a valid URL, got "${raw}"`);
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    errors.push(`${name} must be an http(s) URL, got "${raw}"`);
    return null;
  }
  if (isProduction && url.protocol !== "https:") {
    errors.push(`${name} must use https in production, got "${raw}"`);
    return null;
  }
  return url;
}

/**
 * Parse the OpenID Connect settings. Every one is required: sign-in and
 * MCP access both depend on them.
 *
 * @param env - environment variable map
 * @param isProduction - whether https URLs are required
 * @param errors - collected validation problems
 * @returns the settings and the public origin, or null when invalid
 */
function parseOidcConfig(
  env: Record<string, string | undefined>,
  isProduction: boolean,
  errors: string[],
): { oidc: OidcConfig; publicOrigin: string } | null {
  const issuer = parseUrlSetting(
    env,
    "JIVEDRIVE_OIDC_ISSUER",
    isProduction,
    errors,
  );
  if (issuer && (issuer.search !== "" || issuer.hash !== "")) {
    errors.push("JIVEDRIVE_OIDC_ISSUER must not have a query or fragment");
  }
  const clientId = env.JIVEDRIVE_OIDC_CLIENT_ID;
  if (!clientId) errors.push("JIVEDRIVE_OIDC_CLIENT_ID must be set");
  const clientSecret = env.JIVEDRIVE_OIDC_CLIENT_SECRET;
  if (!clientSecret) errors.push("JIVEDRIVE_OIDC_CLIENT_SECRET must be set");
  const redirectUri = parseUrlSetting(
    env,
    "JIVEDRIVE_OIDC_REDIRECT_URI",
    isProduction,
    errors,
  );
  const mcpResource = parseUrlSetting(
    env,
    "JIVEDRIVE_MCP_RESOURCE",
    isProduction,
    errors,
  );
  // The protected resource metadata is served from the app's own origin,
  // and RFC 9728 puts it at the resource's origin, so the two must agree.
  if (redirectUri && mcpResource && mcpResource.origin !== redirectUri.origin) {
    errors.push(
      `JIVEDRIVE_MCP_RESOURCE must be on the same origin as JIVEDRIVE_OIDC_REDIRECT_URI (${redirectUri.origin})`,
    );
    return null;
  }
  if (!issuer || !clientId || !clientSecret || !redirectUri || !mcpResource) {
    return null;
  }
  return {
    oidc: {
      issuer: env.JIVEDRIVE_OIDC_ISSUER as string,
      clientId,
      clientSecret,
      redirectUri: env.JIVEDRIVE_OIDC_REDIRECT_URI as string,
      mcpResource: env.JIVEDRIVE_MCP_RESOURCE as string,
    },
    publicOrigin: redirectUri.origin,
  };
}

/** The validated application configuration. */
export interface AppConfig {
  nodeEnv: "development" | "production" | "test";
  port: number;
  /** Path to the SQLite database file. */
  dbPath: string;
  /** Directory containing ordered .sql migration files. */
  migrationsDir: string;
  /** Session lifetime in days. */
  sessionTtlDays: number;
  /** Session idle timeout in days (rolling lastUsedAt clock). */
  sessionIdleDays: number;
  /** Seconds between background search-index scans of each user's space. */
  searchScanIntervalSeconds: number;
  /** Maximum object size, in bytes, eligible for content extraction. */
  searchIndexMaxBytes: number;
  /** Per-client-identity rate limits by route family. */
  rateLimit: {
    /** Maximum requests per minute for /auth/*. */
    authPerMinute: number;
    /** Token-bucket burst capacity for /auth/*. */
    authBurst: number;
    /** Maximum requests per minute for /api/files/*. */
    filesPerMinute: number;
    /** Token-bucket burst capacity for /api/files/*. */
    filesBurst: number;
    /** Maximum requests per minute for /s/* (anonymous share links). */
    shareLinksPerMinute: number;
    /** Token-bucket burst capacity for /s/*. */
    shareLinksBurst: number;
    /**
     * When true, client identity comes from the leftmost X-Forwarded-For
     * value (deployments behind a reverse proxy); when false, the socket
     * remote address is used and X-Forwarded-For is ignored.
     */
    trustProxy: boolean;
  };
  s3: S3Config;
  bootstrapAdmin: BootstrapAdminConfig;
  /**
   * The app's own origin, e.g. "https://drive.example.com", derived from
   * the OIDC redirect URI. Share links are displayed against it and `/mcp`
   * refuses browser requests from any other origin.
   */
  publicOrigin: string;
  oidc: OidcConfig;
  /** rclone sync via OVH-issued S3 keys; null when not configured. */
  ovh: OvhConfig | null;
}

/** Normalise a storage prefix: no leading slash, no ".." segment, exactly
 * one trailing slash. */
function normalizePrefix(
  prefix: string | undefined,
  errors: string[],
  label: string,
): string {
  const value = prefix ?? "";
  if (value === "") return "";
  if (value.startsWith("/")) {
    errors.push(`${label} must not have a leading "/"`);
    return "";
  }
  if (value.split("/").includes("..")) {
    errors.push(`${label} must not contain ".." segments`);
    return "";
  }
  return value.replace(/\/+$/, "") + "/";
}

/** Parse a positive integer, pushing an error for the given label when invalid. */
function parseIntPositive(
  raw: string | undefined,
  label: string,
  errors: string[],
): number | null {
  if (raw === undefined || raw === "") {
    errors.push(`${label} must be set`);
    return null;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    errors.push(`${label} must be a positive integer, got "${raw}"`);
    return null;
  }
  return value;
}

/**
 * Parse and validate the application configuration from environment variables.
 *
 * Required variables: `JIVEDRIVE_S3_ENDPOINT`, `JIVEDRIVE_S3_ACCESS_KEY_ID`,
 * `JIVEDRIVE_S3_SECRET_ACCESS_KEY`, and the OpenID Connect settings
 * `JIVEDRIVE_OIDC_ISSUER`, `JIVEDRIVE_OIDC_CLIENT_ID`,
 * `JIVEDRIVE_OIDC_CLIENT_SECRET`, `JIVEDRIVE_OIDC_REDIRECT_URI` and
 * `JIVEDRIVE_MCP_RESOURCE`. With `NODE_ENV=production` the three URLs must
 * use https. The MCP resource must share the redirect URI's origin, which
 * becomes the app's public origin.
 *
 * @param env - environment variable map, defaults to `process.env`
 * @returns the validated configuration
 * @throws {Error} when any required variable is missing or invalid; the
 *   message lists every problem found. The `JIVEDRIVE_OVH_*` variables are
 *   optional: all unset (or empty) disables rclone sync; once any is set,
 *   all five must be.
 * @example
 * ```ts
 * const config = loadConfig(process.env);
 * ```
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): AppConfig {
  const errors: string[] = [];

  const nodeEnv = env.NODE_ENV ?? "development";
  if (!["development", "production", "test"].includes(nodeEnv)) {
    errors.push(
      `NODE_ENV must be one of development, production, test, got "${nodeEnv}"`,
    );
  }

  const port = parseIntPositive(
    env.JIVEDRIVE_PORT ?? "3000",
    "JIVEDRIVE_PORT",
    errors,
  );
  if (port !== null && (port < 1 || port > 65535)) {
    errors.push(
      `JIVEDRIVE_PORT must be between 1 and 65535, got "${env.JIVEDRIVE_PORT}"`,
    );
  }

  const sessionTtlDays = parseIntPositive(
    env.JIVEDRIVE_SESSION_TTL_DAYS ?? "30",
    "JIVEDRIVE_SESSION_TTL_DAYS",
    errors,
  );

  const sessionIdleDays = parseIntPositive(
    env.JIVEDRIVE_SESSION_IDLE_DAYS ?? "7",
    "JIVEDRIVE_SESSION_IDLE_DAYS",
    errors,
  );

  const searchScanIntervalSeconds = parseIntPositive(
    env.JIVEDRIVE_SEARCH_SCAN_INTERVAL_SECONDS ?? "3600",
    "JIVEDRIVE_SEARCH_SCAN_INTERVAL_SECONDS",
    errors,
  );
  const searchIndexMaxBytes = parseIntPositive(
    env.JIVEDRIVE_SEARCH_INDEX_MAX_BYTES ?? "10485760",
    "JIVEDRIVE_SEARCH_INDEX_MAX_BYTES",
    errors,
  );

  const authPerMinute = parseIntPositive(
    env.JIVEDRIVE_RATE_LIMIT_AUTH_PER_MINUTE ?? "20",
    "JIVEDRIVE_RATE_LIMIT_AUTH_PER_MINUTE",
    errors,
  );
  const authBurst = parseIntPositive(
    env.JIVEDRIVE_RATE_LIMIT_AUTH_BURST ?? "10",
    "JIVEDRIVE_RATE_LIMIT_AUTH_BURST",
    errors,
  );
  const filesPerMinute = parseIntPositive(
    env.JIVEDRIVE_RATE_LIMIT_FILES_PER_MINUTE ?? "300",
    "JIVEDRIVE_RATE_LIMIT_FILES_PER_MINUTE",
    errors,
  );
  const filesBurst = parseIntPositive(
    env.JIVEDRIVE_RATE_LIMIT_FILES_BURST ?? "100",
    "JIVEDRIVE_RATE_LIMIT_FILES_BURST",
    errors,
  );
  const shareLinksPerMinute = parseIntPositive(
    env.JIVEDRIVE_RATE_LIMIT_SHARE_LINKS_PER_MINUTE ?? "60",
    "JIVEDRIVE_RATE_LIMIT_SHARE_LINKS_PER_MINUTE",
    errors,
  );
  const shareLinksBurst = parseIntPositive(
    env.JIVEDRIVE_RATE_LIMIT_SHARE_LINKS_BURST ?? "30",
    "JIVEDRIVE_RATE_LIMIT_SHARE_LINKS_BURST",
    errors,
  );

  let trustProxy = false;
  const rawTrustProxy = env.JIVEDRIVE_TRUST_PROXY ?? "false";
  if (rawTrustProxy === "true") trustProxy = true;
  else if (rawTrustProxy === "false") trustProxy = false;
  else {
    errors.push(
      'JIVEDRIVE_TRUST_PROXY must be "true" or "false", got "' +
        rawTrustProxy +
        '"',
    );
  }

  const s3Endpoint = env.JIVEDRIVE_S3_ENDPOINT;
  if (!s3Endpoint) {
    errors.push("JIVEDRIVE_S3_ENDPOINT must be set");
  } else {
    try {
      const url = new URL(s3Endpoint);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        errors.push(
          `JIVEDRIVE_S3_ENDPOINT must be an http(s) URL, got "${s3Endpoint}"`,
        );
      }
    } catch {
      errors.push(
        `JIVEDRIVE_S3_ENDPOINT must be a valid URL, got "${s3Endpoint}"`,
      );
    }
  }

  if (!env.JIVEDRIVE_S3_ACCESS_KEY_ID) {
    errors.push("JIVEDRIVE_S3_ACCESS_KEY_ID must be set");
  }
  if (!env.JIVEDRIVE_S3_SECRET_ACCESS_KEY) {
    errors.push("JIVEDRIVE_S3_SECRET_ACCESS_KEY must be set");
  }

  const bootstrapUsername = env.JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME ?? null;
  let bootstrapBucket: string | null = null;
  if (bootstrapUsername !== null) {
    if (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(bootstrapUsername)) {
      errors.push(
        "JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME must match [a-z0-9][a-z0-9._-]{0,31}",
      );
    }
    bootstrapBucket = env.JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET ?? null;
    if (
      !bootstrapBucket ||
      !/^(?!.*\.\.)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bootstrapBucket)
    ) {
      errors.push(
        "JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET must be set to a valid S3 bucket name when a bootstrap admin is configured",
      );
    }
  }
  const bootstrapPrefix = normalizePrefix(
    env.JIVEDRIVE_BOOTSTRAP_ADMIN_PREFIX,
    errors,
    "JIVEDRIVE_BOOTSTRAP_ADMIN_PREFIX",
  );

  let bootstrapIsAdmin = true;
  if (bootstrapUsername !== null) {
    const rawIsAdmin = env.JIVEDRIVE_BOOTSTRAP_ADMIN_IS_ADMIN ?? "true";
    if (rawIsAdmin === "true") bootstrapIsAdmin = true;
    else if (rawIsAdmin === "false") bootstrapIsAdmin = false;
    else {
      errors.push(
        'JIVEDRIVE_BOOTSTRAP_ADMIN_IS_ADMIN must be "true" or "false", got "' +
          rawIsAdmin +
          '"',
      );
    }
  }

  const isProduction = nodeEnv === "production";
  const oidc = parseOidcConfig(env, isProduction, errors);

  const ovh = parseOvhConfig(env, errors);

  if (errors.length > 0) {
    throw new Error(`Invalid configuration:\n- ${errors.join("\n- ")}`);
  }

  return {
    nodeEnv: nodeEnv as AppConfig["nodeEnv"],
    port: port as number,
    dbPath: env.JIVEDRIVE_DB_PATH ?? "jivedrive.db",
    migrationsDir:
      env.JIVEDRIVE_MIGRATIONS_DIR ?? resolve(process.cwd(), "migrations"),
    sessionTtlDays: sessionTtlDays as number,
    sessionIdleDays: sessionIdleDays as number,
    searchScanIntervalSeconds: searchScanIntervalSeconds as number,
    searchIndexMaxBytes: searchIndexMaxBytes as number,
    rateLimit: {
      authPerMinute: authPerMinute as number,
      authBurst: authBurst as number,
      filesPerMinute: filesPerMinute as number,
      filesBurst: filesBurst as number,
      shareLinksPerMinute: shareLinksPerMinute as number,
      shareLinksBurst: shareLinksBurst as number,
      trustProxy,
    },
    s3: {
      endpoint: s3Endpoint as string,
      region: env.JIVEDRIVE_S3_REGION ?? "gra",
      accessKeyId: env.JIVEDRIVE_S3_ACCESS_KEY_ID as string,
      secretAccessKey: env.JIVEDRIVE_S3_SECRET_ACCESS_KEY as string,
    },
    bootstrapAdmin: {
      username: bootstrapUsername,
      bucket: bootstrapBucket,
      prefix: bootstrapPrefix,
      isAdmin: bootstrapIsAdmin,
    },
    publicOrigin: (oidc as NonNullable<typeof oidc>).publicOrigin,
    oidc: (oidc as NonNullable<typeof oidc>).oidc,
    ovh,
  };
}
