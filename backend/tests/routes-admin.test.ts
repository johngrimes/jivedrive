import { afterEach, describe, expect, it } from "bun:test";
import type { Database } from "bun:sqlite";
import type { S3Client } from "@aws-sdk/client-s3";
import { fileURLToPath } from "node:url";
import { migrateFromDir, openDatabase } from "../src/db/migrate";
import {
  countAdmins,
  createShare,
  createUser,
  getSessionByToken,
  getShareById,
  getUserById,
  getUserByUsername,
  linkUserOidcSubject,
  listUsers,
} from "../src/db/repository";
import { createSession, validateSession } from "../src/auth/sessions";
import { createApp } from "../src/server";
import { createS3Client } from "../src/s3/client";
import type { AppConfig } from "../src/config";

const migrationsDir = fileURLToPath(new URL("../migrations", import.meta.url));

const databases: Database[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

/** A complete test configuration. */
const config: AppConfig = {
  nodeEnv: "test",
  port: 3000,
  dbPath: ":memory:",
  migrationsDir,
  sessionTtlDays: 30,
  sessionIdleDays: 7,
  searchScanIntervalSeconds: 3600,
  searchIndexMaxBytes: 10485760,
  rateLimit: {
    shareLinksPerMinute: 60,
    shareLinksBurst: 30,
    authPerMinute: 20,
    authBurst: 10,
    filesPerMinute: 300,
    filesBurst: 100,
    trustProxy: false,
  },
  s3: {
    endpoint: "https://s3.gra.io.cloud.ovh.net",
    region: "gra",
    accessKeyId: "AKIAEXAMPLE123",
    secretAccessKey: "s3cr3t",
  },
  bootstrapAdmin: {
    username: null,
    bucket: null,
    prefix: "",
    isAdmin: true,
  },
  publicOrigin: "http://localhost:5173",
  oidc: {
    issuer: "http://localhost:5297",
    clientId: "jivedrive",
    clientSecret: "secret",
    redirectUri: "http://localhost:5173/auth/oidc/callback",
    mcpResource: "http://localhost:5173/mcp",
  },
  ovh: null,
};

const bucket = "jivedrive-prod";

/** The session cookie for the seeded admin. */
const adminCookie = "jivedrive_session=admin-session";

/** The session cookie for the seeded non-admin member. */
const memberCookie = "jivedrive_session=member-session";

/** The admin user list entry returned by the API. */
interface AdminUserBody {
  id: string;
  username: string;
  bucket: string;
  prefix: string;
  isAdmin: boolean;
  createdAt: string;
  /** Whether the user has signed in once, linking their Signet account. */
  signInLinked: boolean;
}

/**
 * Create an app over a fresh in-memory database with a seeded admin and a
 * seeded non-admin member, each with a session.
 *
 * @param withS3Stub - also install a recording S3 stub so tests can prove
 *   no storage calls happen
 * @returns the app, db and the recorded S3 calls
 */
function createAdminApp(withS3Stub = false): {
  app: ReturnType<typeof createApp>;
  db: Database;
  calls: Array<{ name: string }>;
} {
  const db = openDatabase(":memory:");
  migrateFromDir(db, migrationsDir);
  databases.push(db);
  const admin = createUser(db, {
    username: "admin",
    bucket,
    prefix: "users/admin/",
    isAdmin: true,
  });
  createSession(db, admin.id, { token: "admin-session" });
  const member = createUser(db, {
    username: "member",
    bucket,
    prefix: "users/member/",
  });
  createSession(db, member.id, { token: "member-session" });

  const calls: Array<{ name: string }> = [];
  let client: S3Client | undefined;
  if (withS3Stub) {
    const s3Client = createS3Client(config.s3);
    s3Client.send = (async (command: unknown) => {
      calls.push({
        name: (command as { constructor: { name: string } }).constructor.name,
      });
      return {};
    }) as unknown as S3Client["send"];
    client = s3Client;
  }

  const app = createApp({ config, db, s3Client: client });
  return { app, db, calls };
}

/** The seeded admin and member rows. */
function seededUsers(db: Database): {
  admin: NonNullable<ReturnType<typeof getUserByUsername>>;
  member: NonNullable<ReturnType<typeof getUserByUsername>>;
} {
  return {
    admin: getUserByUsername(db, "admin") as NonNullable<
      ReturnType<typeof getUserByUsername>
    >,
    member: getUserByUsername(db, "member") as NonNullable<
      ReturnType<typeof getUserByUsername>
    >,
  };
}

/** POST a create-user request with the admin cookie. */
async function postUser(
  app: ReturnType<typeof createApp>,
  body: unknown,
  cookie = adminCookie,
): Promise<Response> {
  return app.request("/api/admin/users", {
    method: "POST",
    headers: {
      cookie,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("GET /api/admin/users", () => {
  it("lists all users with the contract shape plus createdAt and link state", async () => {
    const { app, db } = createAdminApp();
    linkUserOidcSubject(db, seededUsers(db).admin.id, "sub-admin");

    const res = await app.request("/api/admin/users", {
      headers: { cookie: adminCookie },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { users: AdminUserBody[] };
    expect(body.users).toHaveLength(2);
    const admin = body.users.find((u) => u.username === "admin");
    const member = body.users.find((u) => u.username === "member");
    expect(admin).toMatchObject({
      username: "admin",
      bucket,
      prefix: "users/admin/",
      isAdmin: true,
      signInLinked: true,
    });
    // The subject itself is never sent to clients.
    expect(admin).not.toHaveProperty("oidcSubject");
    expect(admin?.id).toBeTruthy();
    // createdAt is a timestamp extension beyond the contract User schema.
    expect(Number.isNaN(Date.parse(admin?.createdAt ?? ""))).toBe(false);
    expect(member).toMatchObject({
      username: "member",
      bucket,
      prefix: "users/member/",
      isAdmin: false,
      signInLinked: false,
    });
  });

  it("refuses a non-admin with 403 and an unsigned request with 401", async () => {
    const { app } = createAdminApp();

    const forbidden = await app.request("/api/admin/users", {
      headers: { cookie: memberCookie },
    });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ code: "forbidden" });

    const unsigned = await app.request("/api/admin/users");
    expect(unsigned.status).toBe(401);
  });
});

describe("DELETE /api/admin/users", () => {
  /** DELETE a user id with the admin cookie. */
  async function removeUser(
    app: ReturnType<typeof createApp>,
    id: string,
    cookie = adminCookie,
  ): Promise<Response> {
    return app.request(`/api/admin/users?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { cookie },
    });
  }

  it("removes a non-admin user and invalidates their session", async () => {
    const { app, db } = createAdminApp();
    const { member } = seededUsers(db);

    const res = await removeUser(app, member.id);

    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(getUserByUsername(db, "member")).toBeNull();
    // The member's session row is cascade-deleted, so their session token
    // no longer validates (removing a user ends their sessions).
    expect(getSessionByToken(db, "member-session")).toBeNull();
    // The admin and their session survive.
    expect(getUserByUsername(db, "admin")).not.toBeNull();
    expect(getSessionByToken(db, "admin-session")).not.toBeNull();
  });

  it("does not allow removing your own account", async () => {
    const { app, db } = createAdminApp();
    // A second admin exists, so removing yourself is not a last-admin
    // case: it hits the remove-self protection.
    createUser(db, {
      username: "second",
      bucket,
      prefix: "users/second/",
      isAdmin: true,
    });
    const { admin } = seededUsers(db);

    const res = await removeUser(app, admin.id);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "remove_self" });
    expect(getUserByUsername(db, "admin")).not.toBeNull();
  });

  it("does not allow removing the last admin", async () => {
    const { app, db } = createAdminApp();
    const { admin } = seededUsers(db);

    const res = await removeUser(app, admin.id);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "last_admin" });
    expect(getUserByUsername(db, "admin")).not.toBeNull();
  });

  it("allows removing an admin when another admin remains", async () => {
    const { app, db } = createAdminApp();
    const second = createUser(db, {
      username: "second",
      bucket,
      prefix: "users/second/",
      isAdmin: true,
    });

    const res = await removeUser(app, second.id);

    expect(res.status).toBe(204);
    expect(getUserByUsername(db, "second")).toBeNull();
    expect(getUserByUsername(db, "admin")).not.toBeNull();
  });

  it("returns 204 for an unknown id (idempotent removal)", async () => {
    const { app } = createAdminApp();

    const res = await removeUser(app, "no-such-user");

    expect(res.status).toBe(204);
  });

  it("rejects a missing id with 400", async () => {
    const { app } = createAdminApp();

    const res = await app.request("/api/admin/users", {
      method: "DELETE",
      headers: { cookie: adminCookie },
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "bad_request" });
  });

  it("never touches storage: no S3 calls during a user removal", async () => {
    const { app, db, calls } = createAdminApp(true);
    const { member } = seededUsers(db);

    const res = await removeUser(app, member.id);

    expect(res.status).toBe(204);
    // FR-014: removing a user must not delete any objects in storage; the
    // admin routes have no S3 dependency and no command is ever sent.
    expect(calls).toHaveLength(0);
  });

  it("refuses a non-admin with 403 and an unsigned request with 401", async () => {
    const { app, db } = createAdminApp();
    const { member } = seededUsers(db);

    const forbidden = await removeUser(app, member.id, memberCookie);
    expect(forbidden.status).toBe(403);
    expect(getUserByUsername(db, "member")).not.toBeNull();

    const unsigned = await app.request("/api/admin/users?id=x", {
      method: "DELETE",
    });
    expect(unsigned.status).toBe(401);
  });
});

describe("POST /api/admin/users", () => {
  it("creates a user with their bucket and prefix, not yet linked", async () => {
    const { app, db } = createAdminApp();

    const res = await postUser(app, {
      username: "carol",
      bucket,
      prefix: "users/carol/",
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { user: AdminUserBody };
    expect(body.user).toMatchObject({
      username: "carol",
      bucket,
      prefix: "users/carol/",
      isAdmin: false,
      signInLinked: false,
    });
    const stored = getUserByUsername(db, "carol");
    expect(stored?.id).toBe(body.user.id);
    expect(stored?.oidcSubject).toBeNull();
  });

  it("records the admin flag and normalises the prefix", async () => {
    const { app, db } = createAdminApp();

    const res = await postUser(app, {
      username: "carol",
      bucket,
      prefix: "teams/carol",
      isAdmin: true,
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { user: AdminUserBody };
    expect(body.user).toMatchObject({ isAdmin: true, prefix: "teams/carol/" });
    expect(getUserByUsername(db, "carol")?.isAdmin).toBe(true);
  });

  it("returns 409 when the username is already a user", async () => {
    const { app, db } = createAdminApp();

    const res = await postUser(app, {
      username: "member",
      bucket,
      prefix: "users/other/",
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "username_taken" });
    expect(getUserByUsername(db, "member")?.prefix).toBe("users/member/");
  });

  it("rejects invalid username, bucket, prefix and body shapes with 400", async () => {
    const { app, db, calls } = createAdminApp();

    const badBodies: unknown[] = [
      { username: "Alice!", bucket, prefix: "users/alice/" },
      { username: "alice", bucket: "Invalid_Bucket_Name", prefix: "u/" },
      { username: "alice", bucket, prefix: "/leading/slash/" },
      { username: "alice", bucket, prefix: "users/../bob/" },
      { username: "alice", bucket, prefix: "u/", isAdmin: "yes" },
      {},
      { username: "alice", bucket },
      "not json",
    ];
    for (const body of badBodies) {
      const res = await postUser(app, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      const json = (await res.json()) as { code: string };
      expect(["invalid_input", "bad_request"].includes(json.code)).toBe(true);
    }
    expect(listUsers(db)).toHaveLength(2);
    expect(calls).toHaveLength(0);
  });

  it("refuses a non-admin with 403 and an unsigned request with 401", async () => {
    const { app, db } = createAdminApp();

    const forbidden = await postUser(
      app,
      { username: "carol", bucket, prefix: "users/carol/" },
      memberCookie,
    );
    expect(forbidden.status).toBe(403);

    const unsigned = await app.request("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "carol",
        bucket,
        prefix: "users/carol/",
      }),
    });
    expect(unsigned.status).toBe(401);
    expect(getUserByUsername(db, "carol")).toBeNull();
  });
});

describe("DELETE /api/admin/users/:id/sign-in-link", () => {
  /** Reset a user's sign-in link with the admin cookie. */
  async function resetLink(
    app: ReturnType<typeof createApp>,
    id: string,
    cookie = adminCookie,
  ): Promise<Response> {
    return app.request(
      `/api/admin/users/${encodeURIComponent(id)}/sign-in-link`,
      { method: "DELETE", headers: { cookie } },
    );
  }

  it("unlinks the Signet account and ends the user's sessions", async () => {
    const { app, db } = createAdminApp();
    const { member } = seededUsers(db);
    linkUserOidcSubject(db, member.id, "sub-member");
    createSession(db, member.id, { token: "member-session-2" });

    const res = await resetLink(app, member.id);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: AdminUserBody };
    expect(body.user).toMatchObject({
      username: "member",
      signInLinked: false,
    });
    expect(getUserById(db, member.id)?.oidcSubject).toBeNull();
    expect(validateSession(db, "member-session")).toBeNull();
    expect(validateSession(db, "member-session-2")).toBeNull();
    // The user row, and everyone else's sessions, are untouched.
    expect(getUserById(db, member.id)).not.toBeNull();
    expect(validateSession(db, "admin-session")).not.toBeNull();
  });

  it("lets the user link again by username on their next sign-in", async () => {
    const { app, db } = createAdminApp();
    const { member } = seededUsers(db);
    linkUserOidcSubject(db, member.id, "sub-old");

    await resetLink(app, member.id);

    expect(linkUserOidcSubject(db, member.id, "sub-new")).toBe(true);
  });

  it("allows resetting the last admin, keeping the admin count", async () => {
    const { app, db } = createAdminApp();
    const { admin } = seededUsers(db);
    linkUserOidcSubject(db, admin.id, "sub-admin");

    const res = await resetLink(app, admin.id);

    expect(res.status).toBe(200);
    expect(countAdmins(db)).toBe(1);
    expect(validateSession(db, "admin-session")).toBeNull();
  });

  it("returns 404 for an unknown user", async () => {
    const { app, db } = createAdminApp();

    const res = await resetLink(app, "no-such-user");

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "not_found" });
    expect(validateSession(db, "member-session")).not.toBeNull();
  });

  it("refuses a non-admin with 403 and an unsigned request with 401", async () => {
    const { app, db } = createAdminApp();
    const { member } = seededUsers(db);
    linkUserOidcSubject(db, member.id, "sub-member");

    const forbidden = await resetLink(app, member.id, memberCookie);
    expect(forbidden.status).toBe(403);
    const unsigned = await app.request(
      `/api/admin/users/${member.id}/sign-in-link`,
      { method: "DELETE" },
    );
    expect(unsigned.status).toBe(401);
    expect(getUserById(db, member.id)?.oidcSubject).toBe("sub-member");
  });
});

describe("removed invite and passkey endpoints", () => {
  it("no longer serves invites or passkey resets", async () => {
    const { app, db } = createAdminApp();
    const { member } = seededUsers(db);
    for (const [method, path] of [
      ["GET", "/api/admin/invites"],
      ["POST", "/api/admin/invites"],
      ["POST", "/api/admin/invites/x/resend"],
      ["DELETE", "/api/admin/invites/x"],
      ["DELETE", `/api/admin/users/${member.id}/passkeys`],
    ] as const) {
      const res = await app.request(path, {
        method,
        headers: { cookie: adminCookie },
      });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });
});

describe("DELETE /api/admin/users removes shares (FR-014, T032)", () => {
  /** Session cookies for the extra seeded users. */
  const aliceCookie = "jivedrive_session=alice-session";
  const bobCookie = "jivedrive_session=bob-session";
  const carolCookie = "jivedrive_session=carol-session";

  /** The outgoing share shape per the contract `ShareOutgoing` schema. */
  interface ShareOutgoingBody {
    id: string;
    folder: string;
    folderName: string;
    recipient: { id: string; username: string };
    createdAt: string;
  }

  /** The incoming share shape per the contract `ShareIncoming` schema. */
  interface ShareIncomingBody {
    id: string;
    folder: string;
    folderName: string;
    sharer: { id: string; username: string };
  }

  /** The response of GET /api/shares. */
  interface ListSharesBody {
    incoming: ShareIncomingBody[];
    outgoing: ShareOutgoingBody[];
  }

  it("removes the deleted user's shares in both directions and leaves other users' shares untouched", async () => {
    const { app, db } = createAdminApp();

    // alice and bob share with each other in BOTH directions (alice ->
    // bob on projects, bob -> alice on docs); carol holds an unrelated
    // share so the cascade is proven scoped to the deleted user.
    const alice = createUser(db, {
      username: "alice",
      bucket,
      prefix: "users/alice/",
    });
    const bob = createUser(db, {
      username: "bob",
      bucket,
      prefix: "users/bob/",
    });
    const carol = createUser(db, {
      username: "carol",
      bucket,
      prefix: "users/carol/",
    });
    createSession(db, alice.id, { token: "alice-session" });
    createSession(db, bob.id, { token: "bob-session" });
    createSession(db, carol.id, { token: "carol-session" });

    const aliceToBob = createShare(db, {
      ownerUserId: alice.id,
      recipientUserId: bob.id,
      folder: "projects",
    });
    const bobToAlice = createShare(db, {
      ownerUserId: bob.id,
      recipientUserId: alice.id,
      folder: "docs",
    });
    const carolToAlice = createShare(db, {
      ownerUserId: carol.id,
      recipientUserId: alice.id,
      folder: "media",
    });
    const allShares = db.query("SELECT COUNT(*) AS n FROM shares").get() as {
      n: number;
    };
    expect(allShares.n).toBe(3);

    // DELETE the target with the admin cookie (same shape as the
    // removeUser helper above; that helper is scoped to its own block).
    const res = await app.request(
      `/api/admin/users?id=${encodeURIComponent(bob.id)}`,
      { method: "DELETE", headers: { cookie: adminCookie } },
    );
    expect(res.status).toBe(204);

    // FR-014: zero share rows reference bob in either direction — the FK
    // cascade alone did the cleanup (T033: repository.deleteUser only
    // deletes the user row).
    const bobRows = db
      .query(
        "SELECT COUNT(*) AS n FROM shares WHERE ownerUserId = ? OR recipientUserId = ?",
      )
      .get(bob.id, bob.id) as { n: number };
    expect(bobRows.n).toBe(0);

    // alice's listing no longer mentions bob in either direction: her
    // outgoing share of projects (to bob) and her incoming mount (docs,
    // shared by bob) are both gone.
    const aliceRes = await app.request("/api/shares", {
      headers: { cookie: aliceCookie },
    });
    expect(aliceRes.status).toBe(200);
    const aliceBody = (await aliceRes.json()) as ListSharesBody;
    expect(
      aliceBody.outgoing.some((share) => share.recipient.username === "bob"),
    ).toBe(false);
    expect(
      aliceBody.incoming.some((share) => share.sharer.username === "bob"),
    ).toBe(false);
    expect(aliceBody.outgoing).toHaveLength(0);
    // Shares not involving bob survive: carol's grant to alice is still
    // listed, and it is alice's only incoming share.
    expect(aliceBody.incoming.map((share) => share.id)).toEqual([
      carolToAlice.id,
    ]);
    expect(getShareById(db, aliceToBob.id)).toBeNull();
    expect(getShareById(db, bobToAlice.id)).toBeNull();
    expect(getShareById(db, carolToAlice.id)).not.toBeNull();

    // The deletion's cascade also ends bob's session (existing deletion
    // rules), so his cookie no longer authenticates.
    expect(getSessionByToken(db, "bob-session")).toBeNull();
    const bobRes = await app.request("/api/shares", {
      headers: { cookie: bobCookie },
    });
    expect(bobRes.status).toBe(401);

    // carol's shares and listing are untouched by bob's removal.
    const carolRes = await app.request("/api/shares", {
      headers: { cookie: carolCookie },
    });
    expect(carolRes.status).toBe(200);
    const carolBody = (await carolRes.json()) as ListSharesBody;
    expect(
      carolBody.outgoing.some((share) => share.recipient.username === "alice"),
    ).toBe(true);
    expect(carolBody.incoming).toHaveLength(0);
  });
});
