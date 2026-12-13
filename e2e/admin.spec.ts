import { expect, test } from "@playwright/test";
import type { BrowserContext, Page, TestInfo } from "@playwright/test";
import {
  STUB_PROVIDER_NAME,
  expectNoHorizontalOverflow,
  expectSignedInAs,
  signInWithProvider,
} from "./helpers";

/**
 * Start signed in as the pre-seeded admin (the admin session is seeded in
 * e2eServer like alice's browse-session) and open the user management
 * page.
 *
 * @param page - the page
 * @param context - the browser context
 */
async function openAdmin(page: Page, context: BrowserContext): Promise<void> {
  await context.addCookies([
    {
      name: "jivedrive_session",
      value: "admin-session",
      url: "http://localhost:5173",
    },
  ]);
  await page.goto("/admin");
  await expect(
    page.getByRole("heading", { name: "User management" }),
  ).toBeVisible();
}

/**
 * A row in the users table whose username cell contains the given text
 * exactly. Exact matching (not substring) so usernames like "ina" never
 * match a row for "gina". The match targets the username's own nested
 * span: the cell also carries stacked metadata below the breakpoints, so
 * its accessible name is the concatenation, not the bare username.
 *
 * @param page - the page
 * @param text - the exact username
 * @returns the matching row locator
 */
function userRow(page: Page, text: string) {
  return page.getByRole("table", { name: "Users" }).locator("tbody tr", {
    has: page.getByRole("cell").getByText(text, { exact: true }),
  });
}

/**
 * Fill the add-user form and submit it for the given username.
 *
 * @param page - the page
 * @param username - the new username
 */
async function addUser(page: Page, username: string): Promise<void> {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Bucket").fill("jivedrive-prod");
  await page.getByLabel("Prefix").fill(`users/${username}/`);
  await page.getByRole("button", { name: "Add user" }).click();
}

/**
 * A username unique to this test attempt. The e2e server keeps one
 * in-memory database for the whole run, retries included, and adding an
 * existing username is refused (409).
 *
 * @param base - the readable base username
 * @param testInfo - test info providing the retry count
 * @returns the attempt-unique username
 */
function attemptUsername(base: string, testInfo: TestInfo): string {
  return `${base}-r${testInfo.retry}`;
}

test("an admin adds a user, who then signs in with the provider", async ({
  page,
  context,
  browser,
}, testInfo) => {
  await openAdmin(page, context);

  const username = attemptUsername("hazel", testInfo);
  await addUser(page, username);
  await expect(
    page.getByText(
      `Added user "${username}". They can now sign in with ${STUB_PROVIDER_NAME}.`,
    ),
  ).toBeVisible();
  const row = userRow(page, username);
  await expect(row).toContainText(`users/${username}/`);
  await expect(row).toContainText("Not signed in yet");

  // The new user signs in through the provider in their own browser; the
  // first sign-in links their account by username.
  const userContext = await browser.newContext();
  const userPage = await userContext.newPage();
  await signInWithProvider(userPage, username);
  await expect(userPage).toHaveURL(/\/files/);
  await expectSignedInAs(userPage, username);
  await userContext.close();

  // The admin reloads and sees the account linked.
  await page.reload();
  await expect(userRow(page, username)).toContainText("Linked");

  // The page stays usable at mobile, tablet and desktop widths.
  for (const viewport of [
    { width: 375, height: 667 },
    { width: 768, height: 1024 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(
      page.getByRole("heading", { name: "User management" }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  }
});

test("adding a username that is taken is refused with a clear message", async ({
  page,
  context,
}) => {
  await openAdmin(page, context);
  await addUser(page, "admin");
  await expect(page.getByRole("alert")).toContainText(
    'Username "admin" is already taken',
  );
});

test("an admin removes a user and their session stops working", async ({
  page,
  context,
}) => {
  await openAdmin(page, context);

  // frank is seeded in e2eServer as a dedicated removal target; no other
  // spec depends on him.
  const row = userRow(page, "frank");
  await expect(row).toBeVisible();
  await expect(row).toContainText("Member");

  // Removing requires confirmation (safety); the dialog explains that
  // storage objects are untouched (FR-014).
  await row.getByRole("button", { name: "Remove" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("frank");
  await expect(dialog).toContainText("left untouched");
  await dialog.getByRole("button", { name: "Remove" }).click();

  // Explicit success feedback and the row disappears from the user list.
  await expect(page.getByText(/Removed user "frank"/)).toBeVisible();
  await expect(userRow(page, "frank")).toHaveCount(0);

  // The removed user's pre-seeded session is cascade-deleted: /auth/me no
  // longer reports them. Replace the admin cookie in this context's jar
  // with frank's token for the check.
  await context.addCookies([
    {
      name: "jivedrive_session",
      value: "frank-session",
      url: "http://localhost:5173",
    },
  ]);
  const me = await page.request.get("/auth/me");
  expect(me.status()).toBe(200);
  const body = (await me.json()) as { user: unknown };
  expect(body.user).toBeNull();
});

test("an admin resets a user's sign-in and the user links again on their next sign-in", async ({
  page,
  context,
  browser,
}) => {
  await openAdmin(page, context);

  // kate is seeded linked to an old subject with a session. A retry finds
  // her linked to stub-kate from the previous attempt; either way she is
  // linked, so the reset is available.
  const row = userRow(page, "kate");
  await expect(row).toContainText("Linked");
  await row.getByRole("button", { name: "Reset sign-in" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("kate");
  await expect(dialog).toContainText("next sign-in");
  await dialog.getByRole("button", { name: "Reset sign-in" }).click();

  await expect(page.getByText(/Sign-in reset for "kate"/)).toBeVisible();
  await expect(userRow(page, "kate")).toContainText("Not signed in yet");

  // Her sessions ended with the reset.
  const kateContext = await browser.newContext();
  await kateContext.addCookies([
    {
      name: "jivedrive_session",
      value: "kate-session",
      url: "http://localhost:5173",
    },
  ]);
  const katePage = await kateContext.newPage();
  const me = await katePage.request.get("/auth/me");
  expect(await me.json()).toEqual({ user: null });

  // Her next sign-in links her account again, to her new subject.
  await signInWithProvider(katePage, "kate");
  await expect(katePage).toHaveURL(/\/files/);
  await expectSignedInAs(katePage, "kate");
  await kateContext.close();

  await page.reload();
  await expect(userRow(page, "kate")).toContainText("Linked");
});

test("a non-admin cannot access user management", async ({ page, context }) => {
  // Sign in as alice via her pre-seeded session (admin link is hidden to
  // non-admins; see browse.spec).
  await context.addCookies([
    {
      name: "jivedrive_session",
      value: "browse-session",
      url: "http://localhost:5173",
    },
  ]);
  await page.goto("/admin");
  await expect(page.getByText(/admin access required/i)).toBeVisible();

  // The API itself refuses non-admins with 403 on every endpoint.
  const users = await page.request.get("/api/admin/users");
  expect(users.status()).toBe(403);
  const create = await page.request.post("/api/admin/users", {
    data: { username: "x", bucket: "b", prefix: "x/" },
  });
  expect(create.status()).toBe(403);
  const reset = await page.request.delete("/api/admin/users/x/sign-in-link");
  expect(reset.status()).toBe(403);
  const remove = await page.request.delete("/api/admin/users?id=x");
  expect(remove.status()).toBe(403);
});
