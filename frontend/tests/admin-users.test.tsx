import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { SessionContext } from "../src/auth/sessionContext";
import { AdminUsersPage } from "../src/pages/AdminUsers";

/**
 * Build a JSON response for the fetch stub.
 *
 * @param body - payload
 * @param status - HTTP status
 * @returns a Response carrying the JSON body
 */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A signed-in ADMIN session value for the page's context. */
const adminSession = {
  user: {
    id: "admin-1",
    username: "admin",
    bucket: "jivedrive-prod",
    prefix: "users/admin/",
    isAdmin: true,
  },
  loading: false,
  refresh: async () => {},
  signOut: async () => {},
};

/** A stubbed API route: a JSON body plus the HTTP status. */
interface StubRoute {
  body: unknown;
  status: number;
}

/**
 * A dynamic route handler, used when a test must control the response
 * timing (e.g. a deferred promise for in-flight assertions).
 */
type RouteHandler = (
  url: string,
  init?: RequestInit,
) => Response | Promise<Response>;

/**
 * Stub global fetch to serve the admin API: the initial user list, user
 * creation and the sign-in reset response, plus any test-supplied route
 * overrides. Routes are keyed by "METHOD url" and each call gets a
 * fresh Response so repeated GETs (initial load plus the reload after
 * an action) are not blocked by a consumed body.
 *
 * @param overrides - extra or replacing route entries
 * @returns the fetch mock for assertions
 */
function stubAdminApi(
  overrides: Record<string, StubRoute | RouteHandler> = {},
): Mock {
  const routes: Record<string, StubRoute | RouteHandler> = {
    "GET /api/admin/users": {
      status: 200,
      body: {
        users: [
          {
            id: "admin-1",
            username: "admin",
            bucket: "jivedrive-prod",
            prefix: "users/admin/",
            isAdmin: true,
            createdAt: "2026-08-10T12:00:00.000Z",
            signInLinked: true,
          },
          {
            id: "target-1",
            username: "kate",
            bucket: "jivedrive-prod",
            prefix: "users/kate/",
            isAdmin: false,
            createdAt: "2026-08-11T12:00:00.000Z",
            signInLinked: true,
          },
          {
            id: "new-1",
            username: "noor",
            bucket: "jivedrive-prod",
            prefix: "users/noor/",
            isAdmin: false,
            createdAt: "2026-08-12T12:00:00.000Z",
            signInLinked: false,
          },
        ],
      },
    },
    "GET /api/admin/scan-status": { status: 200, body: { scans: [] } },
    "GET /auth/provider": { status: 200, body: { name: "Grimes Family" } },
    "POST /api/admin/users": {
      status: 201,
      body: {
        user: {
          id: "new-2",
          username: "omar",
          bucket: "jivedrive-prod",
          prefix: "users/omar/",
          isAdmin: false,
          createdAt: "2026-08-13T12:00:00.000Z",
          signInLinked: false,
        },
      },
    },
    "DELETE /api/admin/users/target-1/sign-in-link": {
      status: 200,
      body: {
        user: {
          id: "target-1",
          username: "kate",
          bucket: "jivedrive-prod",
          prefix: "users/kate/",
          isAdmin: false,
          createdAt: "2026-08-11T12:00:00.000Z",
          signInLinked: false,
        },
      },
    },
  };
  Object.assign(routes, overrides);

  const fetchMock = vi
    .fn()
    .mockImplementation(
      (url: string, init?: RequestInit): Promise<Response> => {
        const method = init?.method ?? "GET";
        const route = routes[`${method} ${url}`];
        if (!route) {
          return Promise.reject(
            new Error(`Unhandled request: ${method} ${url}`),
          );
        }
        if (typeof route === "function") {
          return Promise.resolve(route(url, init));
        }
        return Promise.resolve(jsonResponse(route.body, route.status));
      },
    );
  vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);
  return fetchMock;
}

/**
 * Render the AdminUsersPage into jsdom with a signed-in admin session.
 *
 * @returns the container element holding the rendered page
 */
async function renderAdminUsers(): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <SessionContext.Provider value={adminSession}>
          <AdminUsersPage />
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
 * Find a user's table row by username.
 *
 * @param container - the rendered page
 * @param username - the username to match
 * @returns the row, or undefined when absent
 */
function userRow(
  container: HTMLElement,
  username: string,
): Element | undefined {
  return Array.from(
    container.querySelectorAll('table[aria-label="Users"] tbody tr'),
  ).find((row) => row.textContent?.includes(username));
}

/**
 * Open a user row's actions menu and return its items.
 *
 * @param row - the user's table row
 * @returns the menu item buttons in the open menu
 */
async function openUserActions(
  row: Element | undefined,
): Promise<HTMLButtonElement[]> {
  const trigger = row?.querySelector(
    'button[aria-label^="Actions for "]',
  ) as HTMLButtonElement | null;
  expect(trigger).not.toBeNull();
  await act(async () => {
    trigger?.click();
  });
  return Array.from(
    row?.querySelectorAll('[role="menu"] [role="menuitem"]') ?? [],
  );
}

/**
 * Open a user row's actions menu and choose an action by label.
 *
 * @param row - the user's table row
 * @param label - the action's visible label
 */
async function chooseUserAction(
  row: Element | undefined,
  label: string,
): Promise<void> {
  const items = await openUserActions(row);
  const button = items.find((item) => item.textContent?.trim() === label);
  expect(button).toBeDefined();
  await act(async () => {
    button?.click();
  });
}

describe("AdminUsersPage", () => {
  it("adds a user with their bucket and prefix and reports success", async () => {
    const fetchMock = stubAdminApi();
    const container = await renderAdminUsers();

    // The invite flow is gone: no invites table and no link card.
    expect(container.querySelector('table[aria-label="Invites"]')).toBeNull();
    expect(container.textContent).not.toContain("invite");

    const form = container.querySelector(
      'form[aria-label="Add a user"]',
    ) as HTMLFormElement | null;
    expect(form).not.toBeNull();
    const setValue = (id: string, value: string) => {
      const input = container.querySelector(`#${id}`) as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      setValue("user-username", "omar");
      setValue("user-bucket", "jivedrive-prod");
      setValue("user-prefix", "users/omar/");
    });
    await act(async () => {
      form?.requestSubmit();
    });

    const post = fetchMock.mock.calls.find(
      ([url, init]) =>
        url === "/api/admin/users" &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      username: "omar",
      bucket: "jivedrive-prod",
      prefix: "users/omar/",
      isAdmin: false,
    });
    expect(container.textContent).toContain(
      'Added user "omar". They can now sign in with Grimes Family.',
    );
  });

  it("shows whether each user has linked their sign-in", async () => {
    stubAdminApi();
    const container = await renderAdminUsers();

    const rows = Array.from(
      container.querySelectorAll('table[aria-label="Users"] tbody tr'),
    );
    const noor = rows.find((row) => row.textContent?.includes("noor"));
    const kate = rows.find((row) => row.textContent?.includes("kate"));
    expect(noor?.textContent).toContain("Not signed in yet");
    expect(kate?.textContent).toContain("Linked");
    // Only a linked user has a sign-in to reset.
    const noorItems = await openUserActions(noor);
    expect(noorItems.map((item) => item.textContent?.trim())).not.toContain(
      "Reset sign-in",
    );
    const kateItems = await openUserActions(kate);
    expect(kateItems.map((item) => item.textContent?.trim())).toContain(
      "Reset sign-in",
    );
  });

  it("hides every row's actions behind one menu and marks the current user", async () => {
    stubAdminApi();
    const container = await renderAdminUsers();

    const rows = Array.from(
      container.querySelectorAll('table[aria-label="Users"] tbody tr'),
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(
        row.querySelectorAll('button[aria-label^="Actions for "]'),
      ).toHaveLength(1);
      expect(row.querySelector('[role="menu"]')).toBeNull();
      expect(row.querySelector('[role="menuitem"]')).toBeNull();
    }

    const admin = userRow(container, "admin");
    const username = admin?.querySelector("td")?.textContent ?? "";
    expect(username).toContain("you");
    const adminItems = await openUserActions(admin);
    expect(adminItems.map((item) => item.textContent?.trim())).not.toContain(
      "Remove",
    );
  });

  it("resets a user's sign-in after confirmation and reports success", async () => {
    const fetchMock = stubAdminApi();
    const container = await renderAdminUsers();

    const kateRow = userRow(container, "kate");
    await chooseUserAction(kateRow, "Reset sign-in");
    const dialog = container.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("kate");
    expect(dialog?.textContent).toContain("next sign-in");
    // A native modal dialog, opened with showModal().
    expect(dialog?.tagName).toBe("DIALOG");
    expect(dialog?.hasAttribute("open")).toBe(true);
    const confirmButton = Array.from(
      dialog?.querySelectorAll("button") ?? [],
    ).find((button) => button.textContent?.trim() === "Reset sign-in");
    await act(async () => {
      confirmButton?.click();
    });

    expect(container.textContent).toContain('Sign-in reset for "kate".');
    const deleteCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === "/api/admin/users/target-1/sign-in-link" &&
        (init as RequestInit | undefined)?.method === "DELETE",
    );
    expect(deleteCalls).toHaveLength(1);
  });

  it("rebuilds a user's search index and reports it was started (T026)", async () => {
    const fetchMock = stubAdminApi({
      "POST /api/admin/users/target-1/reindex": {
        status: 202,
        body: { started: true },
      },
    });
    const container = await renderAdminUsers();

    const kateRow = userRow(container, "kate");
    expect(kateRow).toBeDefined();
    const items = await openUserActions(kateRow);
    const rebuildButton = items.find(
      (item) => item.textContent?.trim() === "Rebuild index",
    );
    expect(rebuildButton).toBeDefined();
    expect(rebuildButton?.disabled).toBe(false);

    await act(async () => {
      rebuildButton?.click();
    });

    // An explicit notice states the rebuild was started (constitution V:
    // no silent success); the scan itself runs in the background.
    expect(container.textContent).toContain(
      'Search index rebuild started for "kate".',
    );
    const reopened = await openUserActions(kateRow);
    expect(
      reopened.find((item) => item.textContent?.trim() === "Rebuild index")
        ?.disabled,
    ).toBe(false);

    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === "/api/admin/users/target-1/reindex" &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect(postCalls).toHaveLength(1);
  });

  it("disables the row action while the rebuild is in flight (T026)", async () => {
    let resolveReindex: (res: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveReindex = resolve;
    });
    const fetchMock = stubAdminApi({
      "POST /api/admin/users/target-1/reindex": () => pending,
    });
    const container = await renderAdminUsers();
    const kateRow = userRow(container, "kate");
    await chooseUserAction(kateRow, "Rebuild index");

    const inFlight = (await openUserActions(kateRow)).find((item) =>
      item.textContent?.includes("Rebuilding…"),
    );
    expect(inFlight?.disabled).toBe(true);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);

    await act(async () => {
      resolveReindex(jsonResponse({ started: true }));
    });

    expect(container.textContent).toContain(
      'Search index rebuild started for "kate".',
    );
  });

  it("Escape dismisses the removal confirmation without removing anyone", async () => {
    const fetchMock = stubAdminApi();
    const container = await renderAdminUsers();
    const kateRow = userRow(container, "kate");

    await chooseUserAction(kateRow, "Remove");
    const dialog = container.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("Remove kate?");
    await act(async () => {
      dialog?.dispatchEvent(new Event("cancel", { cancelable: true }));
    });

    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(
      fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === "DELETE",
      ),
    ).toHaveLength(0);
  });

  it("surfaces an explicit error when the rebuild fails (T026)", async () => {
    stubAdminApi({
      "POST /api/admin/users/target-1/reindex": {
        status: 500,
        body: { error: "Reconciliation failed", code: "internal" },
      },
    });
    const container = await renderAdminUsers();
    const kateRow = userRow(container, "kate");
    await chooseUserAction(kateRow, "Rebuild index");

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Reconciliation failed");
    expect(container.textContent).not.toContain("Search index rebuilt");
  });

  it("gives every row action an accessible name that contains its visible label", async () => {
    stubAdminApi({});
    const container = await renderAdminUsers();

    // WCAG 2.5.3 (label in name): speech users say what they see, so an
    // aria-label must not replace the visible words.
    const labelled = Array.from(
      container.querySelectorAll("table button[aria-label]"),
    );
    expect(labelled.length).toBeGreaterThan(0);
    for (const button of labelled) {
      const visible = button.textContent?.trim() ?? "";
      if (visible === "") continue;
      expect(button.getAttribute("aria-label")).toContain(visible);
    }
  });

  it("renders the per-user scan status card from the endpoint", async () => {
    stubAdminApi({
      "GET /api/admin/scan-status": {
        status: 200,
        body: {
          scans: [
            {
              userId: "admin-1",
              username: "admin",
              state: "ok",
              startedAt: "2026-08-30T05:03:14.104Z",
              finishedAt: "2026-08-30T05:24:52.446Z",
              counts: { indexed: 3, reindexed: 1, removed: 2 },
              error: null,
            },
            {
              userId: "target-1",
              username: "kate",
              state: "error",
              startedAt: "2026-08-30T05:03:14.104Z",
              finishedAt: "2026-08-30T05:03:15.000Z",
              counts: null,
              error:
                "RequestTimeTooSkewed: The difference between the request time and the current time is too large.",
            },
          ],
        },
      },
    });
    const container = await renderAdminUsers();

    const scanTable = container.querySelector(
      'table[aria-label="Search index scan status"]',
    );
    expect(scanTable).not.toBeNull();
    const text = scanTable?.textContent ?? "";
    expect(text).toContain("admin");
    expect(text).toContain("ok");
    expect(text).toContain("error");
    expect(text).toContain("RequestTimeTooSkewed");
  });

  it("polls the scan status every 5 seconds while the page is open", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = stubAdminApi();
      await renderAdminUsers();
      const scanCalls = () =>
        fetchMock.mock.calls.filter(([url]) => url === "/api/admin/scan-status")
          .length;
      const afterMount = scanCalls();
      expect(afterMount).toBeGreaterThanOrEqual(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(scanCalls()).toBeGreaterThan(afterMount);
    } finally {
      vi.useRealTimers();
    }
  });

  it("surfaces a scan-status failure inside the card, not a blank page", async () => {
    stubAdminApi({
      "GET /api/admin/scan-status": {
        status: 500,
        body: { error: "Registry exploded", code: "internal" },
      },
    });
    const container = await renderAdminUsers();

    // The card still renders (heading present) and the failure is
    // surfaced as an alert rather than replacing the page.
    expect(container.textContent).toContain("Search index scans");
    const alerts = Array.from(container.querySelectorAll('[role="alert"]'));
    expect(
      alerts.some(
        (alert) => alert.textContent?.includes("Registry exploded") === true,
      ),
    ).toBe(true);
  });
});

describe("AdminUsersPage provider name", () => {
  /**
   * Add omar through the form and open kate's sign-in reset dialog.
   *
   * @param container - the rendered page
   * @returns the reset dialog's text
   */
  async function addUserAndOpenReset(container: HTMLElement): Promise<string> {
    const setValue = (id: string, value: string) => {
      const input = container.querySelector(`#${id}`) as HTMLInputElement;
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      setValue("user-username", "omar");
      setValue("user-bucket", "jivedrive-prod");
      setValue("user-prefix", "users/omar/");
    });
    await act(async () => {
      (
        container.querySelector(
          'form[aria-label="Add a user"]',
        ) as HTMLFormElement
      ).requestSubmit();
    });
    const kateRow = userRow(container, "kate");
    await chooseUserAction(kateRow, "Reset sign-in");
    return container.querySelector('[role="alertdialog"]')?.textContent ?? "";
  }

  it("names the provider when it has a name", async () => {
    stubAdminApi();
    const container = await renderAdminUsers();

    expect(container.textContent).toContain(
      "The username must match the user's Grimes Family username.",
    );
    const dialog = await addUserAndOpenReset(container);
    expect(container.textContent).toContain(
      'Added user "omar". They can now sign in with Grimes Family.',
    );
    expect(dialog).toContain('The Grimes Family account linked to "kate"');
  });

  it("uses generic wording when the provider has no name", async () => {
    stubAdminApi({
      "GET /auth/provider": { status: 200, body: { name: null } },
    });
    const container = await renderAdminUsers();

    expect(container.textContent).toContain(
      "The username must match the user's username at the sign-in service.",
    );
    const dialog = await addUserAndOpenReset(container);
    expect(container.textContent).toContain(
      'Added user "omar". They can now sign in.',
    );
    expect(dialog).toContain('The sign-in account linked to "kate"');
  });

  it("uses generic wording when the provider name cannot be loaded", async () => {
    stubAdminApi({
      "GET /auth/provider": { status: 503, body: { error: "unavailable" } },
    });
    const container = await renderAdminUsers();

    expect(container.textContent).toContain(
      "The username must match the user's username at the sign-in service.",
    );
  });
});
