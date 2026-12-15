/**
 * Short-lived, single-use state for web sign-ins in flight.
 *
 * `GET /auth/oidc/login` creates a login holding the OAuth `state`, the
 * OpenID `nonce` and the PKCE verifier, and binds it to the browser with
 * an httpOnly cookie carrying the login's random id. The callback takes
 * the login (once) by that cookie and checks the returned `state` against
 * it, so a callback that this browser did not start is refused.
 *
 * Logins live in memory: JiveDrive runs a single replica, and a restart
 * only costs a sign-in in flight a retry. The store is bounded by a time
 * limit and a size cap (oldest evicted first), and `/auth/*` is
 * rate-limited.
 */
import { createPkcePair, randomValue } from "./oidc";

/** Name of the cookie binding a sign-in to the browser. */
export const LOGIN_COOKIE_NAME = "jivedrive_oidc_login";

/** Path the login cookie is scoped to (login and callback). */
const LOGIN_COOKIE_PATH = "/auth/oidc";

/** Lifetime of a sign-in in flight: 10 minutes. */
export const LOGIN_TTL_MS = 10 * 60 * 1000;

/** One sign-in in flight. */
export interface LoginState {
  state: string;
  nonce: string;
  codeVerifier: string;
  codeChallenge: string;
  /** Epoch milliseconds. */
  createdAt: number;
}

/** Options for {@link createLoginStateStore}. */
export interface LoginStateStoreOptions {
  /** Time limit in milliseconds (default {@link LOGIN_TTL_MS}). */
  ttlMs?: number;
  /** Maximum logins held (default 1000). */
  maxEntries?: number;
  /** Clock in epoch milliseconds; defaults to Date.now. */
  now?: () => number;
}

/** The store of sign-ins in flight. */
export interface LoginStateStore {
  /**
   * Start a sign-in.
   *
   * @returns the id for the cookie and the login
   */
  create(): { id: string; login: LoginState };
  /**
   * Take a sign-in by id, removing it.
   *
   * @param id - the id from the cookie
   * @returns the login, or null when unknown or expired
   */
  take(id: string): LoginState | null;
  /** @returns the number of logins held */
  size(): number;
}

/**
 * Create an in-memory login state store.
 *
 * @param options - time limit, size cap and clock
 * @returns the store
 */
export function createLoginStateStore(
  options: LoginStateStoreOptions = {},
): LoginStateStore {
  const ttlMs = options.ttlMs ?? LOGIN_TTL_MS;
  const maxEntries = options.maxEntries ?? 1000;
  const now = options.now ?? Date.now;
  // A Map iterates in insertion order, so the first entry is the oldest.
  const logins = new Map<string, LoginState>();

  const sweep = (): void => {
    for (const [id, login] of logins) {
      if (now() - login.createdAt < ttlMs) break;
      logins.delete(id);
    }
  };

  return {
    create() {
      sweep();
      while (logins.size >= maxEntries) {
        const oldest = logins.keys().next().value;
        if (oldest === undefined) break;
        logins.delete(oldest);
      }
      const { verifier, challenge } = createPkcePair();
      const id = randomValue();
      const login: LoginState = {
        state: randomValue(),
        nonce: randomValue(),
        codeVerifier: verifier,
        codeChallenge: challenge,
        createdAt: now(),
      };
      logins.set(id, login);
      return { id, login };
    },
    take(id) {
      const login = logins.get(id);
      if (!login) return null;
      logins.delete(id);
      return now() - login.createdAt < ttlMs ? login : null;
    },
    size() {
      return logins.size;
    },
  };
}

/**
 * Build the Set-Cookie value binding a sign-in to the browser. SameSite=Lax
 * is what lets the cookie ride along on the provider's top-level redirect
 * back to the callback.
 *
 * @param id - the login id
 * @param options - whether to add the Secure attribute
 * @returns a Set-Cookie header value
 */
export function loginCookie(id: string, options: { secure: boolean }): string {
  const secure = options.secure ? "; Secure" : "";
  return `${LOGIN_COOKIE_NAME}=${id}; Path=${LOGIN_COOKIE_PATH}; HttpOnly${secure}; SameSite=Lax; Max-Age=${LOGIN_TTL_MS / 1000}`;
}

/**
 * Build the Set-Cookie value clearing the login cookie.
 *
 * @param options - whether to add the Secure attribute
 * @returns a Set-Cookie header value
 */
export function clearLoginCookie(options: { secure: boolean }): string {
  const secure = options.secure ? "; Secure" : "";
  return `${LOGIN_COOKIE_NAME}=; Path=${LOGIN_COOKIE_PATH}; HttpOnly${secure}; SameSite=Lax; Max-Age=0`;
}
