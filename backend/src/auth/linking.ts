/**
 * Account linking: which JiveDrive user an OpenID Connect sign-in is.
 *
 * A user is linked to one Signet subject (`sub`). A sign-in by a linked
 * subject is that user. On a user's first sign-in, the ID token's
 * `preferred_username` must equal the JiveDrive username of a user who is
 * not linked yet, and the subject is linked to that user. Anything else is
 * refused: users are never created here, because an admin must create
 * each user with their storage bucket and prefix first.
 */
import type { Database } from "bun:sqlite";
import {
  getUserByOidcSubject,
  getUserByUsername,
  linkUserOidcSubject,
} from "../db/repository";
import type { User } from "../db/repository";

/** The identity claims linking reads. */
export interface SignInIdentity {
  sub: string;
  preferred_username?: unknown;
}

/** The outcome of {@link resolveSignInUser}. */
export type SignInResolution =
  | {
      ok: true;
      user: User;
      /** True when this sign-in made the link. */
      linked: boolean;
    }
  | { ok: false; reason: "no_account" };

/**
 * Resolve the JiveDrive user for a verified sign-in, linking the subject on
 * a user's first sign-in.
 *
 * @param db - database connection
 * @param identity - the verified ID token's `sub` and `preferred_username`
 * @returns the user, or a refusal when no JiveDrive account matches
 */
export function resolveSignInUser(
  db: Database,
  identity: SignInIdentity,
): SignInResolution {
  const linked = getUserByOidcSubject(db, identity.sub);
  if (linked) return { ok: true, user: linked, linked: false };

  const username = identity.preferred_username;
  if (typeof username !== "string" || username === "") {
    return { ok: false, reason: "no_account" };
  }
  const candidate = getUserByUsername(db, username);
  if (!candidate || candidate.oidcSubject !== null) {
    return { ok: false, reason: "no_account" };
  }
  if (!linkUserOidcSubject(db, candidate.id, identity.sub)) {
    return { ok: false, reason: "no_account" };
  }
  return {
    ok: true,
    user: { ...candidate, oidcSubject: identity.sub },
    linked: true,
  };
}
