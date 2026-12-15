/**
 * Unit tests for the Register page in its Gambol auth frame: the invite's
 * read-only details, the busy passkey button and explicit failures.
 *
 * Author: John Grimes
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { SessionContext } from "../src/auth/sessionContext";
import { Register } from "../src/pages/Register";

const { startRegistration } = vi.hoisted(() => ({
  startRegistration: vi.fn(),
}));

vi.mock("@simplewebauthn/browser", () => ({ startRegistration }));

/** The invite the register options endpoint returns. */
const invite = {
  options: { challenge: "c" },
  username: "vera",
  bucket: "jivedrive-prod",
  prefix: "users/vera/",
};

/**
 * Stub fetch so the register options call answers with one response.
 *
 * @param body - the JSON body
 * @param status - the HTTP status
 */
function stubOptions(body: unknown, status = 200): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
}

/**
 * Render the Register page at a URL.
 *
 * @param url - the initial URL, carrying the token
 * @returns the container element
 */
async function renderRegister(url: string): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[url]}>
        <SessionContext.Provider
          value={{
            user: null,
            loading: false,
            refresh: async () => {},
            signOut: async () => {},
          }}
        >
          <Register />
        </SessionContext.Provider>
      </MemoryRouter>,
    );
  });
  return container;
}

/**
 * Find the Create passkey button.
 *
 * @param container - the rendered page
 * @returns the button, or undefined
 */
function createButton(container: HTMLElement): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("Create passkey"),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  startRegistration.mockReset();
  document.body.innerHTML = "";
});

describe("Register", () => {
  it("shows the invite's details in the auth frame without a main of its own", async () => {
    stubOptions(invite);
    const container = await renderRegister("/register?token=invite-vera");

    expect(container.querySelector("main")).toBeNull();
    expect(container.querySelector(".gambol-auth-brand h1")?.textContent).toBe(
      "JiveDrive",
    );
    const username = container.querySelector(
      ".gambol-field #invite-username",
    ) as HTMLInputElement | null;
    expect(username?.value).toBe("vera");
    expect(username?.readOnly).toBe(true);
    expect(container.textContent).toContain("Bucket: jivedrive-prod");
    expect(container.textContent).toContain("Prefix: users/vera/");
  });

  it("marks Create passkey busy during the ceremony and shows a failure", async () => {
    stubOptions(invite);
    const { promise, reject } = Promise.withResolvers<never>();
    startRegistration.mockReturnValue(promise);
    const container = await renderRegister("/register?token=invite-vera");

    await act(async () => {
      createButton(container)?.click();
    });
    expect(createButton(container)?.getAttribute("aria-busy")).toBe("true");
    expect(createButton(container)?.disabled).toBe(true);

    await act(async () => {
      reject(new Error("NotAllowedError"));
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "The passkey prompt was cancelled or failed. Try again.",
    );
    expect(createButton(container)?.hasAttribute("aria-busy")).toBe(false);
    expect(createButton(container)?.disabled).toBe(false);
  });

  it("explains an expired invite with no Create passkey button", async () => {
    stubOptions({ error: "Expired", code: "invite_expired" }, 410);
    const container = await renderRegister("/register?token=old");

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "This invite has expired",
    );
    expect(createButton(container)).toBeUndefined();
  });

  it("shows the registration check while the invite loads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(new Promise<Response>(() => {})),
    );
    const container = await renderRegister("/register?token=invite-vera");

    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Checking your registration…",
    );
  });
});
