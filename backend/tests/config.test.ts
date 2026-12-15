import { describe, expect, it } from "bun:test";
import { loadConfig } from "../src/config";

/** The OpenID Connect settings every environment must provide. */
const oidcEnv: Record<string, string | undefined> = {
  JIVEDRIVE_OIDC_ISSUER: "https://auth.example.com/t/gp/e/drive",
  JIVEDRIVE_OIDC_CLIENT_ID: "jivedrive",
  JIVEDRIVE_OIDC_CLIENT_SECRET: "client-secret",
  JIVEDRIVE_OIDC_REDIRECT_URI: "https://drive.example.com/auth/oidc/callback",
  JIVEDRIVE_MCP_RESOURCE: "https://drive.example.com/mcp",
};

/**
 * A minimal valid environment: only the required S3 credentials and the
 * OpenID Connect settings are set. Everything else must fall back to
 * defaults.
 */
const minimalEnv: Record<string, string | undefined> = {
  JIVEDRIVE_S3_ENDPOINT: "https://s3.gra.io.cloud.ovh.net",
  JIVEDRIVE_S3_ACCESS_KEY_ID: "AKIAEXAMPLE123",
  JIVEDRIVE_S3_SECRET_ACCESS_KEY: "s3cr3t",
  ...oidcEnv,
};

describe("loadConfig", () => {
  it("applies defaults for every optional variable", () => {
    const config = loadConfig(minimalEnv);

    expect(config.nodeEnv).toBe("development");
    expect(config.port).toBe(3000);
    expect(config.dbPath).toBe("jivedrive.db");
    expect(config.sessionIdleDays).toBe(7);
    expect(config.searchScanIntervalSeconds).toBe(3600);
    expect(config.searchIndexMaxBytes).toBe(10485760);
    expect(config.rateLimit).toEqual({
      authPerMinute: 20,
      authBurst: 10,
      filesPerMinute: 300,
      filesBurst: 100,
      shareLinksPerMinute: 60,
      shareLinksBurst: 30,
      trustProxy: false,
    });
    expect(config.s3.endpoint).toBe("https://s3.gra.io.cloud.ovh.net");
    expect(config.s3.region).toBe("gra");
    expect(config.s3.accessKeyId).toBe("AKIAEXAMPLE123");
    expect(config.s3.secretAccessKey).toBe("s3cr3t");
    expect(config.bootstrapAdmin).toEqual({
      username: null,
      bucket: null,
      prefix: "",
      isAdmin: true,
    });
  });

  it("parses numeric and string overrides from the environment", () => {
    const config = loadConfig({
      ...minimalEnv,
      JIVEDRIVE_PORT: "8080",
      JIVEDRIVE_SESSION_TTL_DAYS: "7",
      JIVEDRIVE_DB_PATH: "/var/lib/jivedrive/jivedrive.db",
      JIVEDRIVE_S3_REGION: "sbg",
      NODE_ENV: "production",
    });

    expect(config.port).toBe(8080);
    expect(config.sessionTtlDays).toBe(7);
    expect(config.dbPath).toBe("/var/lib/jivedrive/jivedrive.db");
    expect(config.s3.region).toBe("sbg");
    expect(config.nodeEnv).toBe("production");
  });

  it("parses the bootstrap admin configuration and normalises its prefix", () => {
    const config = loadConfig({
      ...minimalEnv,
      JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME: "admin",
      JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET: "jivedrive-prod",
      JIVEDRIVE_BOOTSTRAP_ADMIN_PREFIX: "users/admin",
    });

    expect(config.bootstrapAdmin).toEqual({
      username: "admin",
      bucket: "jivedrive-prod",
      prefix: "users/admin/",
      isAdmin: true,
    });
  });

  it("defaults the bootstrap admin flag to true", () => {
    const config = loadConfig({
      ...minimalEnv,
      JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME: "admin",
      JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET: "jivedrive-prod",
    });

    expect(config.bootstrapAdmin.isAdmin).toBe(true);
  });

  it("parses an explicit bootstrap admin flag", () => {
    const config = loadConfig({
      ...minimalEnv,
      JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME: "admin",
      JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET: "jivedrive-prod",
      JIVEDRIVE_BOOTSTRAP_ADMIN_IS_ADMIN: "false",
    });

    expect(config.bootstrapAdmin.isAdmin).toBe(false);
  });

  it("rejects an invalid bootstrap admin flag", () => {
    expect(() =>
      loadConfig({
        ...minimalEnv,
        JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME: "admin",
        JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET: "jivedrive-prod",
        JIVEDRIVE_BOOTSTRAP_ADMIN_IS_ADMIN: "yes",
      }),
    ).toThrow(/JIVEDRIVE_BOOTSTRAP_ADMIN_IS_ADMIN/);
  });

  it("allows an empty bootstrap admin prefix for the bucket root", () => {
    const config = loadConfig({
      ...minimalEnv,
      JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME: "admin",
      JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET: "jivedrive-prod",
    });

    expect(config.bootstrapAdmin.prefix).toBe("");
  });

  it("rejects a missing S3 endpoint", () => {
    const env = { ...minimalEnv };
    delete env.JIVEDRIVE_S3_ENDPOINT;

    expect(() => loadConfig(env)).toThrow(/JIVEDRIVE_S3_ENDPOINT/);
  });

  it("rejects a missing S3 access key", () => {
    const env = { ...minimalEnv };
    delete env.JIVEDRIVE_S3_ACCESS_KEY_ID;

    expect(() => loadConfig(env)).toThrow(/JIVEDRIVE_S3_ACCESS_KEY_ID/);
  });

  it("rejects a missing S3 secret access key", () => {
    const env = { ...minimalEnv };
    delete env.JIVEDRIVE_S3_SECRET_ACCESS_KEY;

    expect(() => loadConfig(env)).toThrow(/JIVEDRIVE_S3_SECRET_ACCESS_KEY/);
  });

  it("lists every validation problem in one error", () => {
    expect(() => loadConfig({})).toThrow(/JIVEDRIVE_S3_ENDPOINT/);
    expect(() => loadConfig({})).toThrow(/JIVEDRIVE_S3_ACCESS_KEY_ID/);
    expect(() => loadConfig({})).toThrow(/JIVEDRIVE_S3_SECRET_ACCESS_KEY/);
  });

  it("rejects a non-URL S3 endpoint", () => {
    expect(() =>
      loadConfig({ ...minimalEnv, JIVEDRIVE_S3_ENDPOINT: "not a url" }),
    ).toThrow(/JIVEDRIVE_S3_ENDPOINT/);
  });

  it("rejects an invalid port", () => {
    for (const value of ["abc", "0", "-1", "70000", "1.5"]) {
      expect(() =>
        loadConfig({ ...minimalEnv, JIVEDRIVE_PORT: value }),
      ).toThrow(/JIVEDRIVE_PORT/);
    }
  });

  it("rejects an invalid session TTL", () => {
    for (const value of ["abc", "0", "-7"]) {
      expect(() =>
        loadConfig({ ...minimalEnv, JIVEDRIVE_SESSION_TTL_DAYS: value }),
      ).toThrow(/JIVEDRIVE_SESSION_TTL_DAYS/);
    }
  });

  it("parses the session idle days with a default of 7 (T002)", () => {
    expect(loadConfig(minimalEnv).sessionIdleDays).toBe(7);
    expect(
      loadConfig({ ...minimalEnv, JIVEDRIVE_SESSION_IDLE_DAYS: "14" })
        .sessionIdleDays,
    ).toBe(14);
  });

  it("rejects an invalid session idle days value (T002)", () => {
    for (const value of ["abc", "0", "-7", "1.5"]) {
      expect(() =>
        loadConfig({ ...minimalEnv, JIVEDRIVE_SESSION_IDLE_DAYS: value }),
      ).toThrow(/JIVEDRIVE_SESSION_IDLE_DAYS/);
    }
  });

  it("parses rate-limit overrides and the trust proxy flag (T002)", () => {
    const config = loadConfig({
      ...minimalEnv,
      JIVEDRIVE_RATE_LIMIT_AUTH_PER_MINUTE: "40",
      JIVEDRIVE_RATE_LIMIT_AUTH_BURST: "25",
      JIVEDRIVE_RATE_LIMIT_FILES_PER_MINUTE: "600",
      JIVEDRIVE_RATE_LIMIT_FILES_BURST: "200",
      JIVEDRIVE_RATE_LIMIT_SHARE_LINKS_PER_MINUTE: "120",
      JIVEDRIVE_RATE_LIMIT_SHARE_LINKS_BURST: "50",
      JIVEDRIVE_TRUST_PROXY: "true",
    });

    expect(config.rateLimit).toEqual({
      authPerMinute: 40,
      authBurst: 25,
      filesPerMinute: 600,
      filesBurst: 200,
      shareLinksPerMinute: 120,
      shareLinksBurst: 50,
      trustProxy: true,
    });
  });

  it("rejects invalid rate-limit values (T002)", () => {
    for (const key of [
      "JIVEDRIVE_RATE_LIMIT_AUTH_PER_MINUTE",
      "JIVEDRIVE_RATE_LIMIT_AUTH_BURST",
      "JIVEDRIVE_RATE_LIMIT_FILES_PER_MINUTE",
      "JIVEDRIVE_RATE_LIMIT_SHARE_LINKS_PER_MINUTE",
      "JIVEDRIVE_RATE_LIMIT_SHARE_LINKS_BURST",
    ]) {
      for (const value of ["abc", "0", "-5", "2.5"]) {
        expect(() => loadConfig({ ...minimalEnv, [key]: value })).toThrow(
          new RegExp(key),
        );
      }
    }
  });

  it("rejects an invalid trust proxy value (T002)", () => {
    for (const value of ["yes", "1", "TRUE", ""]) {
      expect(() =>
        loadConfig({ ...minimalEnv, JIVEDRIVE_TRUST_PROXY: value }),
      ).toThrow(/JIVEDRIVE_TRUST_PROXY/);
    }
  });

  it("parses the search scan interval with a default of 3600 seconds (T002)", () => {
    expect(loadConfig(minimalEnv).searchScanIntervalSeconds).toBe(3600);
    expect(
      loadConfig({
        ...minimalEnv,
        JIVEDRIVE_SEARCH_SCAN_INTERVAL_SECONDS: "60",
      }).searchScanIntervalSeconds,
    ).toBe(60);
  });

  it("rejects an invalid search scan interval (T002)", () => {
    for (const value of ["abc", "0", "-1", "1.5"]) {
      expect(() =>
        loadConfig({
          ...minimalEnv,
          JIVEDRIVE_SEARCH_SCAN_INTERVAL_SECONDS: value,
        }),
      ).toThrow(/JIVEDRIVE_SEARCH_SCAN_INTERVAL_SECONDS/);
    }
  });

  it("parses the search index size cap with a default of 10 MiB (T002)", () => {
    expect(loadConfig(minimalEnv).searchIndexMaxBytes).toBe(10485760);
    expect(
      loadConfig({ ...minimalEnv, JIVEDRIVE_SEARCH_INDEX_MAX_BYTES: "5242880" })
        .searchIndexMaxBytes,
    ).toBe(5242880);
  });

  it("rejects an invalid search index size cap (T002)", () => {
    for (const value of ["abc", "0", "-1", "1.5"]) {
      expect(() =>
        loadConfig({ ...minimalEnv, JIVEDRIVE_SEARCH_INDEX_MAX_BYTES: value }),
      ).toThrow(/JIVEDRIVE_SEARCH_INDEX_MAX_BYTES/);
    }
  });

  it("rejects a bootstrap admin without a bucket", () => {
    expect(() =>
      loadConfig({
        ...minimalEnv,
        JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME: "admin",
      }),
    ).toThrow(/JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET/);
  });

  it("rejects a bootstrap prefix with a leading slash", () => {
    expect(() =>
      loadConfig({
        ...minimalEnv,
        JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME: "admin",
        JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET: "jivedrive-prod",
        JIVEDRIVE_BOOTSTRAP_ADMIN_PREFIX: "/users/admin/",
      }),
    ).toThrow(/JIVEDRIVE_BOOTSTRAP_ADMIN_PREFIX/);
  });

  it("rejects a bootstrap prefix containing a .. segment (T053)", () => {
    expect(() =>
      loadConfig({
        ...minimalEnv,
        JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME: "admin",
        JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET: "jivedrive-prod",
        JIVEDRIVE_BOOTSTRAP_ADMIN_PREFIX: "users/../bob/",
      }),
    ).toThrow(/JIVEDRIVE_BOOTSTRAP_ADMIN_PREFIX/);
  });

  it("accepts a bootstrap prefix with two dots inside a segment (T053)", () => {
    const config = loadConfig({
      ...minimalEnv,
      JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME: "admin",
      JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET: "jivedrive-prod",
      JIVEDRIVE_BOOTSTRAP_ADMIN_PREFIX: "users/a..b",
    });
    expect(config.bootstrapAdmin.prefix).toBe("users/a..b/");
  });

  it("parses the OpenID Connect settings", () => {
    const config = loadConfig(minimalEnv);

    expect(config.oidc).toEqual({
      issuer: "https://auth.example.com/t/gp/e/drive",
      clientId: "jivedrive",
      clientSecret: "client-secret",
      redirectUri: "https://drive.example.com/auth/oidc/callback",
      mcpResource: "https://drive.example.com/mcp",
    });
  });

  it("derives the public origin from the redirect URI", () => {
    expect(loadConfig(minimalEnv).publicOrigin).toBe(
      "https://drive.example.com",
    );
    expect(
      loadConfig({
        ...minimalEnv,
        JIVEDRIVE_OIDC_REDIRECT_URI: "http://localhost:5173/auth/oidc/callback",
        JIVEDRIVE_MCP_RESOURCE: "http://localhost:5173/mcp",
      }).publicOrigin,
    ).toBe("http://localhost:5173");
  });

  it("requires every OpenID Connect setting, listing each missing one", () => {
    let message = "";
    try {
      loadConfig({
        JIVEDRIVE_S3_ENDPOINT: "https://s3.gra.io.cloud.ovh.net",
        JIVEDRIVE_S3_ACCESS_KEY_ID: "AKIAEXAMPLE123",
        JIVEDRIVE_S3_SECRET_ACCESS_KEY: "s3cr3t",
      });
    } catch (error) {
      message = (error as Error).message;
    }
    for (const name of Object.keys(oidcEnv)) {
      expect(message).toContain(name);
    }
  });

  it("rejects OpenID Connect URLs that are not http(s) URLs", () => {
    for (const name of [
      "JIVEDRIVE_OIDC_ISSUER",
      "JIVEDRIVE_OIDC_REDIRECT_URI",
      "JIVEDRIVE_MCP_RESOURCE",
    ]) {
      for (const value of ["not a url", "ftp://example.com/x"]) {
        expect(() => loadConfig({ ...minimalEnv, [name]: value })).toThrow(
          new RegExp(name),
        );
      }
    }
  });

  it("rejects an issuer with a query or fragment", () => {
    for (const value of [
      "https://auth.example.com/t/gp?x=1",
      "https://auth.example.com/t/gp#x",
    ]) {
      expect(() =>
        loadConfig({ ...minimalEnv, JIVEDRIVE_OIDC_ISSUER: value }),
      ).toThrow(/JIVEDRIVE_OIDC_ISSUER/);
    }
  });

  it("requires https OpenID Connect URLs in production", () => {
    for (const [name, value] of [
      ["JIVEDRIVE_OIDC_ISSUER", "http://auth.example.com/t/gp/e/drive"],
      [
        "JIVEDRIVE_OIDC_REDIRECT_URI",
        "http://drive.example.com/auth/oidc/callback",
      ],
      ["JIVEDRIVE_MCP_RESOURCE", "http://drive.example.com/mcp"],
    ] as const) {
      expect(() =>
        loadConfig({ ...minimalEnv, NODE_ENV: "production", [name]: value }),
      ).toThrow(new RegExp(name));
    }
  });

  it("allows http OpenID Connect URLs outside production", () => {
    const config = loadConfig({
      ...minimalEnv,
      JIVEDRIVE_OIDC_ISSUER: "http://localhost:5297",
      JIVEDRIVE_OIDC_REDIRECT_URI: "http://localhost:5173/auth/oidc/callback",
      JIVEDRIVE_MCP_RESOURCE: "http://localhost:5173/mcp",
    });
    expect(config.oidc.issuer).toBe("http://localhost:5297");
  });

  it("requires the MCP resource to be served from the public origin", () => {
    expect(() =>
      loadConfig({
        ...minimalEnv,
        JIVEDRIVE_MCP_RESOURCE: "https://elsewhere.example.com/mcp",
      }),
    ).toThrow(/JIVEDRIVE_MCP_RESOURCE/);
  });

  it("no longer reads the WebAuthn or enrolment token settings", () => {
    const config = loadConfig({
      ...minimalEnv,
      JIVEDRIVE_WEBAUTHN_RP_ID: "drive.example.com",
      JIVEDRIVE_BOOTSTRAP_ADMIN_ENROLLMENT_TOKEN: "short",
    });
    expect(config).not.toHaveProperty("webauthn");
    expect(config.bootstrapAdmin).not.toHaveProperty("enrollmentToken");
  });
});

describe("loadConfig OVH sync settings", () => {
  /** A complete OVH configuration using the ovh-ca alias. */
  const ovhEnv: Record<string, string | undefined> = {
    JIVEDRIVE_OVH_ENDPOINT: "ovh-ca",
    JIVEDRIVE_OVH_APPLICATION_KEY: "app-key",
    JIVEDRIVE_OVH_APPLICATION_SECRET: "app-secret",
    JIVEDRIVE_OVH_CONSUMER_KEY: "consumer-key",
    JIVEDRIVE_OVH_PROJECT_ID: "0123456789abcdef0123456789abcdef",
  };

  it("is disabled (null) when every OVH variable is unset", () => {
    expect(loadConfig(minimalEnv).ovh).toBeNull();
  });

  it("is disabled when every OVH variable is an empty string", () => {
    const config = loadConfig({
      ...minimalEnv,
      JIVEDRIVE_OVH_ENDPOINT: "",
      JIVEDRIVE_OVH_APPLICATION_KEY: "",
      JIVEDRIVE_OVH_APPLICATION_SECRET: "",
      JIVEDRIVE_OVH_CONSUMER_KEY: "",
      JIVEDRIVE_OVH_PROJECT_ID: "",
    });
    expect(config.ovh).toBeNull();
  });

  it("rejects the endpoint and project ID set without any API credentials", () => {
    let message = "";
    try {
      loadConfig({
        ...minimalEnv,
        JIVEDRIVE_OVH_ENDPOINT: "ovh-ca",
        JIVEDRIVE_OVH_PROJECT_ID: "0123456789abcdef0123456789abcdef",
        JIVEDRIVE_OVH_APPLICATION_KEY: "",
        JIVEDRIVE_OVH_APPLICATION_SECRET: "",
        JIVEDRIVE_OVH_CONSUMER_KEY: "",
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("JIVEDRIVE_OVH_APPLICATION_KEY");
    expect(message).toContain("JIVEDRIVE_OVH_APPLICATION_SECRET");
    expect(message).toContain("JIVEDRIVE_OVH_CONSUMER_KEY");
    expect(message).not.toContain("JIVEDRIVE_OVH_PROJECT_ID");
  });

  it("parses a complete configuration, resolving the endpoint alias", () => {
    expect(loadConfig({ ...minimalEnv, ...ovhEnv }).ovh).toEqual({
      endpoint: "https://ca.api.ovh.com/1.0",
      applicationKey: "app-key",
      applicationSecret: "app-secret",
      consumerKey: "consumer-key",
      projectId: "0123456789abcdef0123456789abcdef",
    });
  });

  it("resolves every endpoint alias", () => {
    const resolveAlias = (alias: string) =>
      loadConfig({ ...minimalEnv, ...ovhEnv, JIVEDRIVE_OVH_ENDPOINT: alias })
        .ovh?.endpoint;
    expect(resolveAlias("ovh-eu")).toBe("https://eu.api.ovh.com/1.0");
    expect(resolveAlias("ovh-ca")).toBe("https://ca.api.ovh.com/1.0");
    expect(resolveAlias("ovh-us")).toBe("https://api.us.ovhcloud.com/1.0");
  });

  it("accepts an explicit http(s) base URL, dropping a trailing slash", () => {
    const resolveUrl = (url: string) =>
      loadConfig({ ...minimalEnv, ...ovhEnv, JIVEDRIVE_OVH_ENDPOINT: url }).ovh
        ?.endpoint;
    expect(resolveUrl("http://localhost:5298")).toBe("http://localhost:5298");
    expect(resolveUrl("https://example.test/1.0/")).toBe(
      "https://example.test/1.0",
    );
  });

  it("rejects an endpoint that is neither an alias nor an http(s) URL", () => {
    expect(() =>
      loadConfig({
        ...minimalEnv,
        ...ovhEnv,
        JIVEDRIVE_OVH_ENDPOINT: "ovh-xx",
      }),
    ).toThrow(/JIVEDRIVE_OVH_ENDPOINT/);
    expect(() =>
      loadConfig({
        ...minimalEnv,
        ...ovhEnv,
        JIVEDRIVE_OVH_ENDPOINT: "ftp://example.test",
      }),
    ).toThrow(/JIVEDRIVE_OVH_ENDPOINT/);
  });

  it("rejects a partial configuration, listing every missing variable", () => {
    let message = "";
    try {
      loadConfig({
        ...minimalEnv,
        JIVEDRIVE_OVH_ENDPOINT: "ovh-ca",
        JIVEDRIVE_OVH_APPLICATION_KEY: "app-key",
        JIVEDRIVE_OVH_CONSUMER_KEY: "",
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("JIVEDRIVE_OVH_APPLICATION_SECRET");
    expect(message).toContain("JIVEDRIVE_OVH_CONSUMER_KEY");
    expect(message).toContain("JIVEDRIVE_OVH_PROJECT_ID");
    expect(message).not.toContain("JIVEDRIVE_OVH_APPLICATION_KEY");
    expect(message).not.toContain("JIVEDRIVE_OVH_ENDPOINT");
  });
});
