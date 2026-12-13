import { describe, expect, it } from "bun:test";
import {
  LOGIN_COOKIE_NAME,
  clearLoginCookie,
  createLoginStateStore,
  loginCookie,
} from "../src/auth/loginState";

describe("createLoginStateStore", () => {
  it("creates a login with fresh state, nonce and PKCE verifier", () => {
    const store = createLoginStateStore();
    const a = store.create();
    const b = store.create();
    expect(a.id).not.toBe(b.id);
    expect(a.login.state).not.toBe(b.login.state);
    expect(a.login.nonce).not.toBe(b.login.nonce);
    expect(a.login.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(a.login.codeChallenge).not.toBe(a.login.codeVerifier);
    for (const value of [a.id, a.login.state, a.login.nonce]) {
      expect(value.length).toBeGreaterThanOrEqual(43);
    }
  });

  it("hands a login out exactly once", () => {
    const store = createLoginStateStore();
    const { id, login } = store.create();
    expect(store.take(id)).toEqual(login);
    expect(store.take(id)).toBeNull();
  });

  it("expires logins after the time limit", () => {
    let clock = 1_000_000;
    const store = createLoginStateStore({ ttlMs: 600_000, now: () => clock });
    const { id } = store.create();
    clock += 600_000;
    expect(store.take(id)).toBeNull();
  });

  it("returns null for unknown ids", () => {
    expect(createLoginStateStore().take("nope")).toBeNull();
  });

  it("evicts the oldest logins beyond the size cap", () => {
    const store = createLoginStateStore({ maxEntries: 3 });
    const ids = [1, 2, 3, 4].map(() => store.create().id);
    expect(store.size()).toBe(3);
    expect(store.take(ids[0] as string)).toBeNull();
    expect(store.take(ids[3] as string)).not.toBeNull();
  });
});

describe("login cookie", () => {
  it("is httpOnly, SameSite=Lax, scoped to /auth/oidc and short-lived", () => {
    expect(loginCookie("abc", { secure: false })).toBe(
      `${LOGIN_COOKIE_NAME}=abc; Path=/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=600`,
    );
    expect(loginCookie("abc", { secure: true })).toContain("; Secure");
  });

  it("is cleared with Max-Age=0", () => {
    expect(clearLoginCookie({ secure: true })).toBe(
      `${LOGIN_COOKIE_NAME}=; Path=/auth/oidc; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    );
  });
});
