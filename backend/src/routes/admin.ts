/**
 * Admin routes: user management for admins only (T051, User Story 6).
 *
 * Every route sits behind `requireUser` plus an admin check (FR-015: a
 * non-admin gets 403). Admins create each user with their storage bucket
 * and prefix; the user then signs in through Signet, and their first
 * sign-in links their Signet account by username (see `auth/linking.ts`).
 * Removal of a user never touches storage objects (FR-014): only the
 * search reindex endpoint uses S3.
 */
import type { S3Client } from "@aws-sdk/client-s3";
import { scanUserSpace } from "../search/indexer";
import type { ScanCounts } from "../search/indexer";
import type { ScanState, ScanStatusRegistry } from "../search/status";
import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import type { Database } from "bun:sqlite";
import type { AppConfig } from "../config";
import type { ServerEnv } from "../server";
import type { OvhClient } from "../ovh";
import { revokeSyncCredential } from "../syncCredentials";
import type { KeyedLock } from "../syncCredentials";
import {
  clearUserOidcSubject,
  countAdmins,
  createUser,
  deleteSessionsByUser,
  deleteUser,
  listSyncCredentials,
  getUserById,
  getUserByUsername,
  listUsers,
  normalizePrefix,
  validateBucket,
  validateUsername,
} from "../db/repository";
import type { User } from "../db/repository";

/** Dependencies for {@link adminRoutes}. */
export interface AdminRouteDeps {
  config: AppConfig;
  db: Database;
  /** Middleware that requires a signed-in user and sets `c.get("user")`. */
  requireUser: MiddlewareHandler<ServerEnv>;
  /** S3 client used by the reindex endpoint's background scan (US4). */
  s3Client: S3Client;
  /** Shared scan status registry the reindex scan reports into. */
  scanStatus: ScanStatusRegistry;
  /**
   * Replacement runner for the reindex scan (production: the scan
   * worker host). When absent the scan runs in-process against
   * {@link s3Client}.
   */
  submitScan?: (user: User) => Promise<ScanCounts>;
  /** OVH API client for rclone sync, or null when not configured. */
  ovh: OvhClient | null;
  /** Per-user lock shared with sync key creation. */
  syncLock: KeyedLock;
}
interface AdminScanStatusResponse {
  userId: string;
  username: string;
  /** "idle" until the process has recorded a scan for the user. */
  state: ScanState | "idle";
  startedAt: string | null;
  finishedAt: string | null;
  counts: ScanCounts | null;
  error: string | null;
}

/** The user shape in the admin list: contract `User` plus createdAt. */
interface AdminUserResponse {
  id: string;
  username: string;
  bucket: string;
  prefix: string;
  isAdmin: boolean;
  /** ISO 8601 timestamp (extension beyond the contract `User` schema). */
  createdAt: string;
  /**
   * Whether the user has signed in once, linking their Signet account.
   * The subject itself is never sent to clients.
   */
  signInLinked: boolean;
}

/**
 * Map a stored user to the admin list shape.
 *
 * @param user - stored user
 * @returns the admin list entry
 */
function toAdminUser(user: User): AdminUserResponse {
  return {
    id: user.id,
    username: user.username,
    bucket: user.bucket,
    prefix: user.prefix,
    isAdmin: user.isAdmin,
    createdAt: user.createdAt,
    signInLinked: user.oidcSubject !== null,
  };
}

/**
 * Build a JSON error response.
 *
 * @param c - Hono context
 * @param status - HTTP status
 * @param message - human-readable message
 * @param code - machine-readable error code
 * @returns a JSON error response
 */
function jsonError(
  c: Context<ServerEnv>,
  status: 400 | 403 | 404 | 409 | 502 | 503,
  message: string,
  code: string,
): Response {
  return c.json({ error: message, code }, status);
}

/**
 * Middleware that refuses non-admin users with 403. Runs after
 * {@link AdminRouteDeps.requireUser}, which guarantees a signed-in user.
 *
 * @returns a Hono middleware handler
 */
function requireAdmin(): MiddlewareHandler<ServerEnv> {
  return async (c, next) => {
    if (!c.get("user").isAdmin) {
      return c.json({ error: "Admin access required", code: "forbidden" }, 403);
    }
    await next();
  };
}

/**
 * Create the admin route module mounted under /api/admin.
 *
 * @param deps - configuration, database and auth middleware
 * @returns a Hono app with the admin routes
 */
export function adminRoutes(deps: AdminRouteDeps): Hono<ServerEnv> {
  const { config, db } = deps;

  const app = new Hono<ServerEnv>();
  app.use("*", deps.requireUser, requireAdmin());

  // List all users (FR-013). The contract `User` schema is honoured
  // exactly; createdAt is included as an extension so the users table can
  // show when the account was created (wireframes/admin-users.html).
  app.get("/users", (c) => {
    return c.json({ users: listUsers(db).map(toAdminUser) }, 200);
  });

  // Remove a user account. Only the user row is deleted; sessions and
  // shares referencing them cascade (data-model.md deletion
  // rules: sessions carry ON DELETE CASCADE, so removing a user ends their
  // sessions). No storage object is touched (FR-014). Removal is
  // idempotent: an unknown id yields 204. Every rclone sync key of the
  // user is revoked at OVH FIRST (deny-all, delete key, delete its OVH
  // user); on the first failure the JiveDrive user is kept, with the keys
  // not yet revoked, so the admin can retry.
  app.delete("/users", async (c) => {
    const id = c.req.query("id") ?? "";
    if (id === "") {
      return jsonError(c, 400, "A user id is required", "bad_request");
    }
    const current = c.get("user");
    // Last-admin protection comes first: when the target is an admin and
    // the only one, removing them would leave no admin at all (the caller
    // must be an admin to be here, so in that case the target is the
    // caller too).
    const target = getUserById(db, id);
    if (!target) return c.body(null, 204);
    if (target.isAdmin && countAdmins(db) <= 1) {
      return jsonError(c, 400, "Cannot remove the last admin", "last_admin");
    }
    if (id === current.id) {
      return jsonError(
        c,
        400,
        "You cannot remove your own account",
        "remove_self",
      );
    }
    // Under the user's sync lock so an in-flight key creation cannot
    // record a new key after the keys were listed here.
    return deps.syncLock.run(id, async () => {
      const credentials = listSyncCredentials(db, id);
      if (credentials.length > 0) {
        const { ovh } = deps;
        if (ovh === null) {
          return jsonError(
            c,
            503,
            "This user has rclone sync keys, but rclone sync is not enabled on this server, so they cannot be removed",
            "sync_disabled",
          );
        }
        for (const credential of credentials) {
          try {
            await revokeSyncCredential(ovh, db, credential);
          } catch (error) {
            console.error(error);
            return jsonError(
              c,
              502,
              "Could not revoke the user's sync keys at the storage provider; the user was not removed. Please try again.",
              "storage_provider_error",
            );
          }
        }
      }
      deleteUser(db, id);
      return c.body(null, 204);
    });
  });

  // Create a user with their storage scope (FR-013). The user signs in
  // through Signet; their first sign-in links their Signet account by
  // username. Validation reuses the repository helpers (data-model.md); a
  // username collision with an existing user is refused with 409.
  app.post("/users", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return jsonError(c, 400, "Invalid JSON body", "bad_request");
    }
    const { username, bucket, prefix, isAdmin } = (body ?? {}) as {
      username?: unknown;
      bucket?: unknown;
      prefix?: unknown;
      isAdmin?: unknown;
    };
    if (
      typeof username !== "string" ||
      typeof bucket !== "string" ||
      typeof prefix !== "string"
    ) {
      return jsonError(
        c,
        400,
        "username, bucket and prefix are required",
        "bad_request",
      );
    }
    if (isAdmin !== undefined && typeof isAdmin !== "boolean") {
      return jsonError(c, 400, "isAdmin must be a boolean", "bad_request");
    }
    try {
      validateUsername(username);
      validateBucket(bucket);
      normalizePrefix(prefix);
    } catch (error) {
      return jsonError(c, 400, (error as Error).message, "invalid_input");
    }
    if (getUserByUsername(db, username)) {
      return jsonError(
        c,
        409,
        `Username "${username}" is already taken`,
        "username_taken",
      );
    }
    const user = createUser(db, {
      username,
      bucket,
      prefix,
      isAdmin: isAdmin ?? false,
    });
    return c.json({ user: toAdminUser(user) }, 201);
  });

  // Reset a user's sign-in link: forget the Signet account linked at their
  // first sign-in and end all their sessions (including the caller's own
  // when resetting self). Their next sign-in links again by username, so
  // this is how an admin moves a user to a different Signet account. The
  // user row and storage objects are untouched, so resetting the last
  // admin is allowed. An unknown user is refused with 404.
  app.delete("/users/:id/sign-in-link", (c) => {
    const id = c.req.param("id");
    const target = getUserById(db, id);
    if (!target) {
      return jsonError(c, 404, "User not found", "not_found");
    }
    clearUserOidcSubject(db, id);
    deleteSessionsByUser(db, id);
    return c.json({ user: toAdminUser({ ...target, oidcSubject: null }) }, 200);
  });

  // Force an immediate search-index reconciliation of one user's space
  // (007-file-search, US4, FR-017): list the target's objects, index
  // new/changed ones (extracting text within the size cap) and remove
  // index rows for vanished objects. A full space can take far longer
  // than a client is willing to wait (a big reindex once outlived
  // Bun's 10s idle timeout and dropped the response), so the scan runs
  // in the background and the request is accepted (202) immediately;
  // the scheduler's next cycle reconciles anything this scan misses.
  // The scan reports its start, success or failure into the shared scan
  // status registry so the scan-status view shows it live.
  // An unknown user is refused with 404 and nothing is scanned.
  app.post("/users/:id/reindex", (c) => {
    const target = getUserById(db, c.req.param("id"));
    if (!target) {
      return jsonError(c, 404, "User not found", "not_found");
    }
    const run = deps.scanStatus.recordStart(target.id);
    // Production routes the scan through the worker host (the scan
    // must never run on the server's main thread); the e2e server and
    // tests scan in-process.
    const runner =
      deps.submitScan ??
      ((user: User) =>
        scanUserSpace(deps.s3Client, db, user, config.searchIndexMaxBytes));
    void runner(target)
      .then((counts) => {
        deps.scanStatus.recordSuccess(run, counts);
      })
      .catch((error: unknown) => {
        deps.scanStatus.recordFailure(run, error);
        console.error(`Search scan failed for user ${target.username}:`, error);
      });
    return c.json({ started: true }, 202);
  });

  // Per-user scan status for the admin view: the latest recorded scan
  // run per user merged with the user list, so a user never scanned
  // (or after a restart, which drops the process-lifetime records)
  // appears as "idle".
  app.get("/scan-status", (c) => {
    const records = deps.scanStatus.all();
    const scans: AdminScanStatusResponse[] = listUsers(db).map((user) => {
      const record = records.get(user.id);
      return {
        userId: user.id,
        username: user.username,
        state: record?.state ?? "idle",
        startedAt: record?.startedAt ?? null,
        finishedAt: record?.finishedAt ?? null,
        counts: record?.counts ?? null,
        error: record?.error ?? null,
      };
    });
    return c.json({ scans }, 200);
  });

  return app;
}
