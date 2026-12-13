import { afterEach, describe, expect, it } from "vitest";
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

afterEach(() => {
  document.body.innerHTML = "";
});

describe("SignIn", () => {
  it("offers a single Sign in with Grimes Private link to the OIDC login", async () => {
    const container = await renderSignIn();

    const links = Array.from(container.querySelectorAll("a"));
    const signIn = links.find((link) =>
      link.textContent?.includes("Sign in with Grimes Private"),
    );
    expect(signIn).toBeDefined();
    expect(signIn?.getAttribute("href")).toBe("/auth/oidc/login");
    // Large enough to operate by touch, full width on a phone.
    expect(signIn?.className).toContain("btn");
    expect(signIn?.className).toContain("w-full");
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
    ["provider_error", "Grimes Private could not complete the sign-in"],
    ["provider_unavailable", "Grimes Private is not reachable right now"],
    ["sign_in_failed", "The sign-in could not be verified"],
    ["something_new", "Sign-in failed"],
  ])("shows a visible message for the %s error", async (code, message) => {
    const container = await renderSignIn(`/?error=${code}`);

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(message);
    // The sign-in link stays available for a retry.
    expect(
      container.querySelector('a[href="/auth/oidc/login"]'),
    ).not.toBeNull();
  });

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
