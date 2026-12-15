import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { SessionContext } from "../src/auth/sessionContext";
import type { SessionValue } from "../src/auth/sessionContext";
import { SignIn } from "../src/pages/SignIn";

/** A signed-out session value. */
const signedOut: SessionValue = {
  user: null,
  loading: false,
  refresh: async () => {},
  signOut: async () => {},
};

/**
 * Render the SignIn page into jsdom at a URL, with a session value.
 *
 * @param url - the initial URL (e.g. "/?error=no_account")
 * @param session - the session value; signed out by default
 * @returns the container element holding the rendered page
 */
async function renderSignIn(
  url = "/",
  session: SessionValue = signedOut,
): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[url]}>
        <SessionContext.Provider value={session}>
          <Routes>
            <Route path="/" element={<SignIn />} />
            <Route path="/files" element={<p>Files page</p>} />
          </Routes>
        </SessionContext.Provider>
      </MemoryRouter>,
    );
  });
  return container;
}

/**
 * Stub global fetch so `GET /auth/provider` answers with a provider name
 * (or null), or fails when given an Error.
 *
 * @param name - the name the backend reports, or an Error to fail with
 */
function stubProvider(name: string | null | Error): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation((url: string) => {
      if (url !== "/auth/provider") {
        return Promise.reject(new Error(`Unhandled request: ${url}`));
      }
      if (name instanceof Error) return Promise.reject(name);
      return Promise.resolve(
        new Response(JSON.stringify({ name }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }),
  );
}

/**
 * The sign-in link of a rendered page.
 *
 * @param container - the rendered page
 * @returns the link to the OIDC login, if present
 */
function signInLink(container: HTMLElement): HTMLAnchorElement | null {
  return container.querySelector('a[href="/auth/oidc/login"]');
}

beforeEach(() => {
  stubProvider("Grimes Family");
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("SignIn", () => {
  it("renders the Gambol auth frame inside the shell's main", async () => {
    const container = await renderSignIn();

    // The page sits in AppShell's single main, so it renders none itself.
    expect(container.querySelector("main")).toBeNull();
    const brand = container.querySelector(
      ".gambol-auth-panel .gambol-auth-brand",
    );
    expect(brand?.querySelector(".gambol-brand-mark svg")).not.toBeNull();
    expect(brand?.querySelector("h1")?.textContent).toBe("JiveDrive");
    expect(container.querySelector(".gambol-card")).not.toBeNull();
    expect(container.querySelector(".gambol-card-body")).not.toBeNull();
  });

  it("offers a single sign-in link named after the provider", async () => {
    const container = await renderSignIn();

    const links = Array.from(container.querySelectorAll("a"));
    expect(links).toHaveLength(1);
    const signIn = signInLink(container);
    expect(signIn?.textContent).toBe("Sign in with Grimes Family");
    expect(container.textContent).toContain(
      "Use your Grimes Family account to access your files",
    );
    // Large enough to operate by touch, full width on a phone.
    expect(signIn?.className).toContain("gambol-btn-primary");
    expect(signIn?.className).toContain("gambol-btn-lg");
    expect(signIn?.className).toContain("gambol-btn-block");
  });

  it.each([
    ["no name", null],
    ["an empty name", ""],
    ["a non-string name", 42 as unknown as string],
    ["a failed request", new Error("offline")],
  ])("uses generic wording for %s", async (_label, name) => {
    stubProvider(name);
    const container = await renderSignIn();

    expect(signInLink(container)?.textContent).toBe("Sign in");
    expect(container.textContent).toContain(
      "Use your account to access your files",
    );
  });

  it("keeps the sign-in link usable while the name loads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => new Promise(() => {})),
    );
    const container = await renderSignIn();

    expect(signInLink(container)?.textContent).toBe("Sign in");
  });

  it("renders the name as text, never as markup", async () => {
    stubProvider("<img src=x onerror=alert(1)>");
    const container = await renderSignIn();

    expect(container.querySelector("img")).toBeNull();
    expect(signInLink(container)?.textContent).toBe(
      "Sign in with <img src=x onerror=alert(1)>",
    );
  });

  it("has no passkey, username or registration paths", async () => {
    const container = await renderSignIn();

    expect(container.querySelector("input")).toBeNull();
    expect(container.querySelector('a[href^="/register"]')).toBeNull();
    expect(container.textContent).not.toContain("passkey");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([
    ["no_account", "There is no JiveDrive account for this sign-in"],
    ["login_expired", "Your sign-in expired or was started elsewhere"],
    ["sign_in_cancelled", "Sign-in was cancelled"],
    ["provider_error", "Grimes Family could not complete the sign-in"],
    ["provider_unavailable", "Grimes Family is not reachable right now"],
    ["sign_in_failed", "The sign-in could not be verified"],
    ["something_new", "Sign-in failed"],
  ])("shows a visible message for the %s error", async (code, message) => {
    const container = await renderSignIn(`/?error=${code}`);

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.className).toContain("gambol-alert-danger");
    expect(alert?.textContent).toContain(message);
    // The sign-in link stays available for a retry.
    expect(
      container.querySelector('a[href="/auth/oidc/login"]'),
    ).not.toBeNull();
  });

  it.each([
    [
      "provider_error",
      "The sign-in service could not complete the sign-in. Please try again.",
    ],
    [
      "provider_unavailable",
      "The sign-in service is not reachable right now. Please try again shortly.",
    ],
  ])(
    "uses generic wording for the %s error without a name",
    async (code, message) => {
      stubProvider(null);
      const container = await renderSignIn(`/?error=${code}`);

      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        message,
      );
    },
  );

  it("tells a user with no account to ask an administrator", async () => {
    const container = await renderSignIn("/?error=no_account");

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "ask an administrator",
    );
  });

  it("sends a signed-in user on to their files", async () => {
    const container = await renderSignIn("/", {
      ...signedOut,
      user: {
        id: "u1",
        username: "alice",
        bucket: "b",
        prefix: "users/alice/",
        isAdmin: false,
      },
    });

    expect(container.textContent).toContain("Files page");
  });
});
