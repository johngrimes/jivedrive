import { afterEach, describe, expect, it } from "bun:test";
import type { Database } from "bun:sqlite";
import { fileURLToPath } from "node:url";
import { migrateFromDir, openDatabase } from "../src/db/migrate";
import {
  clearUserOidcSubject,
  createUser,
  getUserById,
  getUserByOidcSubject,
  linkUserOidcSubject,
} from "../src/db/repository";
import { resolveSignInUser } from "../src/auth/linking";

const migrationsDir = fileURLToPath(new URL("../migrations", import.meta.url));
const databases: Database[] = [];

/** A migrated in-memory database with alice and bob. */
function setup() {
  const db = openDatabase(":memory:");
  migrateFromDir(db, migrationsDir);
  databases.push(db);
  const alice = createUser(db, {
    username: "alice",
    bucket: "jivedrive-test",
    prefix: "users/alice/",
  });
  const bob = createUser(db, {
    username: "bob",
    bucket: "jivedrive-test",
    prefix: "users/bob/",
  });
  return { db, alice, bob };
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("users.oidcSubject", () => {
  it("is null for a new user", () => {
    const { alice } = setup();
    expect(alice.oidcSubject).toBeNull();
  });

  it("links a subject once and finds the user by it", () => {
    const { db, alice } = setup();
    expect(linkUserOidcSubject(db, alice.id, "sub-a")).toBe(true);
    expect(getUserByOidcSubject(db, "sub-a")?.id).toBe(alice.id);
    expect(getUserById(db, alice.id)?.oidcSubject).toBe("sub-a");
    // A linked user is never re-linked to another subject.
    expect(linkUserOidcSubject(db, alice.id, "sub-b")).toBe(false);
    expect(getUserById(db, alice.id)?.oidcSubject).toBe("sub-a");
  });

  it("refuses to link one subject to two users", () => {
    const { db, alice, bob } = setup();
    linkUserOidcSubject(db, alice.id, "sub-a");
    expect(linkUserOidcSubject(db, bob.id, "sub-a")).toBe(false);
    expect(getUserById(db, bob.id)?.oidcSubject).toBeNull();
  });

  it("clears a link", () => {
    const { db, alice } = setup();
    linkUserOidcSubject(db, alice.id, "sub-a");
    clearUserOidcSubject(db, alice.id);
    expect(getUserByOidcSubject(db, "sub-a")).toBeNull();
    expect(linkUserOidcSubject(db, alice.id, "sub-b")).toBe(true);
  });
});

describe("resolveSignInUser", () => {
  it("finds a linked user by subject, whatever the username claim says", () => {
    const { db, alice } = setup();
    linkUserOidcSubject(db, alice.id, "sub-a");
    const result = resolveSignInUser(db, {
      sub: "sub-a",
      preferred_username: "renamed",
    });
    expect(result).toEqual({
      ok: true,
      user: { ...alice, oidcSubject: "sub-a" },
      linked: false,
    });
  });

  it("links an unlinked user by preferred_username on first sign-in", () => {
    const { db, alice } = setup();
    const result = resolveSignInUser(db, {
      sub: "sub-a",
      preferred_username: "alice",
    });
    expect(result).toMatchObject({ ok: true, linked: true });
    expect(getUserByOidcSubject(db, "sub-a")?.id).toBe(alice.id);
  });

  it("refuses a username that is already linked to another subject", () => {
    const { db, alice } = setup();
    linkUserOidcSubject(db, alice.id, "sub-a");
    expect(
      resolveSignInUser(db, { sub: "sub-x", preferred_username: "alice" }),
    ).toEqual({ ok: false, reason: "no_account" });
    expect(getUserById(db, alice.id)?.oidcSubject).toBe("sub-a");
  });

  it("refuses a sign-in with no matching account", () => {
    const { db } = setup();
    expect(
      resolveSignInUser(db, { sub: "sub-x", preferred_username: "nobody" }),
    ).toEqual({ ok: false, reason: "no_account" });
  });

  it("refuses an unlinked sign-in without a string preferred_username", () => {
    const { db } = setup();
    for (const preferred_username of [undefined, 42, ["alice"], ""]) {
      expect(
        resolveSignInUser(db, { sub: "sub-x", preferred_username }),
      ).toEqual({ ok: false, reason: "no_account" });
    }
  });

  it("matches usernames exactly", () => {
    const { db } = setup();
    expect(
      resolveSignInUser(db, { sub: "sub-x", preferred_username: "Alice" }),
    ).toEqual({ ok: false, reason: "no_account" });
  });

  it("never creates users", () => {
    const { db } = setup();
    resolveSignInUser(db, { sub: "sub-x", preferred_username: "carol" });
    const row = db.query("SELECT COUNT(*) AS n FROM users").get() as {
      n: number;
    };
    expect(row.n).toBe(2);
  });
});
