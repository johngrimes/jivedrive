import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { SessionContext } from "../src/auth/sessionContext";
import { SignIn } from "../src/pages/SignIn";

/**
 * Render the SignIn page into jsdom with a signed-out session and a router.
 *
 * The session value is mocked (user null, not loading) so the page renders
 * its signed-out state without any network call; the passkey ceremony is
 * never triggered in these tests.
 *
 * @returns the container element holding the rendered page
 */
async function renderSignIn(): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <SessionContext.Provider
          value={{
            user: null,
            loading: false,
            refresh: async () => {},
            signOut: async () => {},
          }}
        >
          <SignIn />
        </SessionContext.Provider>
      </MemoryRouter>,
    );
  });
  return container;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

/**
 * Find the passkey sign-in button.
 *
 * @param container - the rendered page
 * @returns the button
 */
function passkeyButton(container: HTMLElement): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("Sign in with passkey"),
  );
  if (!found) throw new Error("passkey button not found");
  return found;
}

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
    expect(brand?.querySelector("p")?.textContent).toBe(
      "Use your passkey to access your files",
    );
    expect(passkeyButton(container).className).toContain("gambol-btn-primary");
    // The live regions exist, empty, before any message is put in them.
    expect(container.querySelector('[role="status"]')?.textContent).toBe("");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("");
  });

  it("marks the button busy while waiting for the passkey", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(new Promise<Response>(() => {})),
    );
    const container = await renderSignIn();

    await act(async () => {
      passkeyButton(container).click();
    });

    const busyButton = passkeyButton(container);
    expect(busyButton.getAttribute("aria-busy")).toBe("true");
    expect(busyButton.disabled).toBe(true);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Waiting for your passkey…",
    );
  });

  it("shows an explicit error and re-enables the button when sign-in fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    );
    const container = await renderSignIn();

    await act(async () => {
      passkeyButton(container).click();
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Try again.",
    );
    expect(passkeyButton(container).hasAttribute("aria-busy")).toBe(false);
    expect(passkeyButton(container).disabled).toBe(false);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("");
  });

  it("renders the passkey sign-in button and no register link (T016)", async () => {
    const container = await renderSignIn();

    const passkeyButton = container.querySelector(
      'button[type="button"]',
    ) as HTMLButtonElement | null;
    expect(passkeyButton).not.toBeNull();
    expect(passkeyButton?.textContent).toContain("Sign in with passkey");

    // Registration is token-gated and happens via a full invite link, so
    // the sign-in page offers no in-page register path (FR-001).
    expect(container.querySelector('a[href="/register"]')).toBeNull();
  });

  it("renders no username input and no username fallback form (T016)", async () => {
    const container = await renderSignIn();

    // The username-first flow is gone (FR-001/FR-002): no text input, no
    // "First time?" hint, no Create passkey button on the sign-in page.
    expect(container.querySelector('input[type="text"]')).toBeNull();
    expect(container.querySelector("#username")).toBeNull();
    expect(container.textContent).not.toContain(
      "First time? Use your username",
    );
    expect(container.textContent).not.toContain("Create passkey");
  });
});
