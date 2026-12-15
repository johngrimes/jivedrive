import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SessionProvider } from "../src/auth/SessionProvider";
import { useSession } from "../src/auth/sessionContext";
import type { SessionValue } from "../src/auth/sessionContext";

/**
 * Stub fetch for /auth/me (signed in as alice) and /auth/logout.
 *
 * @param endSessionUrl - what logout reports
 */
function stubAuthApi(endSessionUrl: string | null): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation((url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            url === "/auth/logout"
              ? { endSessionUrl }
              : {
                  user: {
                    id: "u1",
                    username: "alice",
                    bucket: "b",
                    prefix: "users/alice/",
                    isAdmin: false,
                  },
                },
          ),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    ),
  );
}

/**
 * Render a SessionProvider and capture its value.
 *
 * @param redirect - the provider's redirect function
 * @returns a getter for the latest session value
 */
async function renderProvider(
  redirect: (url: string) => void,
): Promise<() => SessionValue> {
  let latest: SessionValue | null = null;
  function Probe() {
    latest = useSession();
    return null;
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <SessionProvider redirect={redirect}>
        <Probe />
      </SessionProvider>,
    );
  });
  return () => latest as unknown as SessionValue;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("SessionProvider sign-out", () => {
  it("clears the user and stays in the app when there is no provider logout", async () => {
    stubAuthApi(null);
    const redirect = vi.fn();
    const session = await renderProvider(redirect);
    expect(session().user?.username).toBe("alice");

    await act(async () => {
      await session().signOut();
    });

    expect(session().user).toBeNull();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("continues to the provider's end-session URL when there is one", async () => {
    stubAuthApi("https://auth.example.com/logout?client_id=jivedrive");
    const redirect = vi.fn();
    const session = await renderProvider(redirect);

    await act(async () => {
      await session().signOut();
    });

    expect(session().user).toBeNull();
    expect(redirect).toHaveBeenCalledWith(
      "https://auth.example.com/logout?client_id=jivedrive",
    );
  });
});
