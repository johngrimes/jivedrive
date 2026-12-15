import { expect, test } from "@playwright/test";
import type { BrowserContext, Locator, Page, TestInfo } from "@playwright/test";
import {
  chooseRowAction,
  downloadFromPopup,
  enableVirtualAuthenticator,
  expectNoHorizontalOverflow,
  expectSignedInAs,
  readStream,
} from "./helpers";

/**
 * A long username at the data-model maximum (32 chars, see
 * `validateUsername` in backend/src/db/repository.ts) and its pre-seeded
 * session. The navbar must truncate it with an ellipsis at 375px instead of
 * overflowing (FR-003, US1 sc.4). Seeded in e2eServer.ts.
 */
const LONG_USERNAME = "this-username-is-really-long";

/** The pre-seeded e2e session cookies (same pattern as e2e/browse.spec.ts). */
const ADMIN_SESSION_COOKIE = {
  name: "jivedrive_session",
  value: "admin-session",
  url: "http://localhost:5173",
};
const BROWSE_SESSION_COOKIE = {
  name: "jivedrive_session",
  value: "browse-session",
  url: "http://localhost:5173",
};
const LONG_USERNAME_SESSION_COOKIE = {
  name: "jivedrive_session",
  value: "longname-session",
  url: "http://localhost:5173",
};
/** Milo's pre-seeded session: the user dedicated to the move specs. */
const MILO_SESSION_COOKIE = {
  name: "jivedrive_session",
  value: "milo-session",
  url: "http://localhost:5173",
};

/** The 375px phone viewport used across the mobile assertions. */
/**
 * Short share links: `<app origin>/s/<12-char base62 token>` (spec 009,
 * FR-001). Same hardcoded origin as the session cookies above.
 */
const SHORT_LINK_PATTERN = /^http:\/\/localhost:5173\/s\/[A-Za-z0-9]{12}$/;

const MOBILE_VIEWPORT = { width: 375, height: 667 };

/**
 * Assert that the element truncates its text with an ellipsis: the CSS must
 * be nowrap + overflow hidden + text-overflow ellipsis, and the text must
 * actually overflow the element's box (scrollWidth > clientWidth).
 *
 * @param page - the page
 * @param locator - the element whose truncation to assert
 */
async function expectTruncated(page: Page, locator: Locator): Promise<void> {
  const metrics = await locator.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      textOverflow: style.textOverflow,
      whiteSpace: style.whiteSpace,
      overflowX: style.overflowX,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    };
  });
  expect(metrics.textOverflow).toBe("ellipsis");
  expect(metrics.whiteSpace).toBe("nowrap");
  expect(metrics.overflowX).toBe("hidden");
  expect(metrics.scrollWidth).toBeGreaterThan(metrics.clientWidth);
}

test.describe("User Story 1 - responsive navigation", () => {
  test("a long username truncates with an ellipsis at 375px without horizontal overflow", async ({
    page,
    context,
  }) => {
    await context.addCookies([LONG_USERNAME_SESSION_COOKIE]);
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.goto("/files");
    await expectSignedInAs(page, LONG_USERNAME);
    await expectNoHorizontalOverflow(page);

    // The sign-in state stays visible (constitution V) while the username
    // ellipsizes inside the header button instead of pushing the page wide
    // (FR-003, US1 sc.4).
    const signInState = page.getByRole("button", {
      name: LONG_USERNAME,
      exact: true,
    });
    const username = signInState.getByText(LONG_USERNAME, { exact: true });
    await expect(username).toBeVisible();
    await expectTruncated(page, username);
  });

  test("a signed-out visitor at 375px sees the brand and Sign in link", async ({
    page,
  }) => {
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.goto("/");
    await expect(page.getByRole("link", { name: "JiveDrive" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});

test.describe("User Story 1 - responsive navigation on a touch screen", () => {
  // Gambol's touch density (44px controls) applies under a coarse pointer.
  test.use({ hasTouch: true });

  test("a non-admin at 375px has an icon-only Settings link at least 44px tall", async ({
    page,
    context,
  }) => {
    await context.addCookies([LONG_USERNAME_SESSION_COOKIE]);
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.goto("/files");
    await expectSignedInAs(page, LONG_USERNAME);

    const settings = page.getByRole("link", { name: "Settings" });
    await expect(settings).toBeVisible();
    await expect(settings.locator("svg")).toBeVisible();
    await expect(settings.getByText("Settings", { exact: true })).toBeHidden();
    const box = await settings.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await expectNoHorizontalOverflow(page);
  });
});

test.describe("User Story 2 - file browser rendered for mobile", () => {
  // Touch emulation matches (pointer: coarse): Gambol's touch density,
  // whose controls are 44px touch targets.
  test.use({ hasTouch: true });

  /** The seeded root file used as the mobile file-row fixture. */
  const FILE_ROW_TEXT = "budget.xlsx";

  /**
   * Start signed in as alice with the pre-seeded session and open /files.
   *
   * @param page - the page
   * @param context - the browser context
   */
  async function startSignedIn(
    page: Page,
    context: BrowserContext,
  ): Promise<void> {
    await context.addCookies([BROWSE_SESSION_COOKIE]);
    await page.goto("/files");
    await expectSignedInAs(page, "alice");
  }

  for (const viewport of [
    MOBILE_VIEWPORT,
    { width: 768, height: 1024 },
    { width: 1280, height: 800 },
  ]) {
    test(`at ${viewport.width}px a file row has one actions trigger whose menu lists every action`, async ({
      page,
      context,
    }) => {
      await startSignedIn(page, context);
      await page.setViewportSize(viewport);
      const row = page.locator("li.gambol-list-item", {
        hasText: FILE_ROW_TEXT,
      });
      await expect(row).toBeVisible();

      // FR-007 / FR-008: the row's only button is the icon-only ⋯ trigger,
      // a touch target at least 44px tall.
      await expect(row.getByRole("button")).toHaveCount(1);
      const trigger = row.getByRole("button", {
        name: `Actions for ${FILE_ROW_TEXT}`,
      });
      await expect(trigger.locator("svg")).toBeVisible();
      expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expectNoHorizontalOverflow(page);

      // Opened, the menu shows each action with its icon and visible
      // label, touch-sized, clickable (not clipped by the row) and inside
      // the viewport.
      await trigger.click();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      const menu = row.getByRole("menu", {
        name: `Actions for ${FILE_ROW_TEXT}`,
      });
      await expect(menu.getByRole("menuitem")).toHaveText([
        "Download",
        "Share",
        "Move",
        "Delete",
      ]);
      for (const action of ["Download", "Share", "Move", "Delete"]) {
        const item = menu.getByRole("menuitem", { name: action });
        await expect(item.locator("svg")).toBeVisible();
        await expect(item.getByText(action, { exact: true })).toBeVisible();
        await expect(item).toBeInViewport({ ratio: 1 });
        expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await item.click({ trial: true });
      }
      await expectNoHorizontalOverflow(page);

      // Escape closes it and returns focus to the trigger.
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(trigger).toBeFocused();

      // Icons replaced the emoji (FR-004): no 📁/📄 anywhere in the rows.
      await expect(page.locator("ul.gambol-list")).not.toContainText([
        "📁",
        "📄",
      ]);
    });
  }

  test("the last row's menu opens fully usable at 375px", async ({
    page,
    context,
  }) => {
    await startSignedIn(page, context);
    await page.setViewportSize(MOBILE_VIEWPORT);

    // The bottom row's menu drops below the list and the fold: opening it
    // brings every item on screen (no manual scroll, not clipped by the
    // row) without widening the page.
    const lastRow = page.locator("li.gambol-list-item").last();
    await lastRow.getByRole("button", { name: /^Actions for / }).click();
    const lastItem = lastRow
      .getByRole("menu", { name: /^Actions for / })
      .getByRole("menuitem")
      .last();
    await expect(lastItem).toBeInViewport({ ratio: 1 });
    await lastItem.click({ trial: true });
    await expectNoHorizontalOverflow(page);

    // A press outside closes it.
    await page.getByText("5 items").click();
    await expect(
      lastRow.getByRole("menu", { name: /^Actions for / }),
    ).toHaveCount(0);
  });

  test("tapping a row's blank space only dismisses an open menu", async ({
    page,
    context,
  }) => {
    await startSignedIn(page, context);
    await page.setViewportSize({ width: 1280, height: 800 });
    let popups = 0;
    page.on("popup", () => {
      popups += 1;
    });

    // Open one row's menu, then tap the empty middle of another file row
    // (well right of its short name, left of its trigger): the menu
    // closes, and no download window opens - only the name downloads.
    const openRow = page.locator("li.gambol-list-item", {
      hasText: FILE_ROW_TEXT,
    });
    await openRow.getByRole("button", { name: /^Actions for / }).click();
    const otherRow = page.locator("li.gambol-list-item", {
      hasText: "data.csv",
    });
    const box = (await otherRow.boundingBox())!;
    await otherRow.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect(
      openRow.getByRole("menu", { name: /^Actions for / }),
    ).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(popups).toBe(0);
  });

  test("downloading from the menu or by tapping the name at 375px gets the file", async ({
    page,
    context,
  }) => {
    await startSignedIn(page, context);
    await page.setViewportSize(MOBILE_VIEWPORT);

    // Navigate into docs/ (folders sort first, so the link is on page 1).
    await page.getByRole("link", { name: /docs/ }).click();
    await expect(
      page.getByRole("navigation", { name: "Breadcrumbs" }),
    ).toContainText("docs");
    await expect(page.getByText("notes.txt")).toBeVisible();

    // US2 sc.4: the menu's Download and the name link both open the
    // presigned URL in a new window, which gets the bytes.
    const row = page.locator("li.gambol-list-item", { hasText: "notes.txt" });
    for (const start of [
      () => chooseRowAction(row, "Download"),
      () => row.getByRole("link", { name: "notes.txt" }).click(),
    ]) {
      const download = await downloadFromPopup(page, start);
      const content = await readStream(await download.createReadStream());
      expect(download.suggestedFilename()).toBe("notes.txt");
      expect(download.url()).toContain("localhost:5299");
      expect(download.url()).toContain("X-Amz-Signature");
      expect(content.toString()).toBe("hello from notes");
    }
  });

  test("a folder row shows a folder icon, navigates on tap, and never shows file actions", async ({
    page,
    context,
  }) => {
    await startSignedIn(page, context);
    await page.setViewportSize(MOBILE_VIEWPORT);

    // US2 sc.3 / US1 (R13): folders stay links (they navigate), carry the
    // folder icon, and their actions menu offers exactly one action -
    // the share-folder item - never the file actions.
    const folderRow = page.locator("li.gambol-list-item", { hasText: "docs" });
    await expect(folderRow.getByRole("link", { name: "docs" })).toBeVisible();
    await expect(folderRow.locator(".gambol-list-lead svg")).toBeVisible();
    await expect(folderRow.getByRole("button")).toHaveCount(1);
    await folderRow.getByRole("button", { name: "Actions for docs" }).click();
    await expect(
      folderRow
        .getByRole("menu", { name: "Actions for docs" })
        .getByRole("menuitem"),
    ).toHaveText(["Share"]);
    await page.keyboard.press("Escape");
    await expect(folderRow).not.toContainText("📁");

    // Tapping the folder navigates into it.
    await folderRow.getByRole("link", { name: "docs" }).click();
    await expect(
      page.getByRole("navigation", { name: "Breadcrumbs" }),
    ).toContainText("docs");
    await expect(page.getByText("notes.txt")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("the toolbar at 375px shows the item count and a usable upload button, no overflow", async ({
    page,
    context,
  }) => {
    await startSignedIn(page, context);
    await page.setViewportSize(MOBILE_VIEWPORT);

    // US2 sc.5: both the item count and the upload button are visible.
    await expect(page.getByText("5 items")).toBeVisible();
    const uploadButton = page.getByText("Upload files", { exact: true });
    await expect(uploadButton).toBeVisible();
    await expect(uploadButton.locator("svg")).toBeVisible();
    expect((await uploadButton.boundingBox())!.height).toBeGreaterThanOrEqual(
      44,
    );
    await expectNoHorizontalOverflow(page);

    // And usable: a file upload actually starts from the toolbar at 375px.
    // Upload into photos/ (not the root or docs/): the root item counts are
    // asserted by browse.spec, and docs/ must stay within one page for
    // upload.spec. The name is unique per attempt so a Playwright retry
    // (CI sets retries=2) never hits the overwrite confirmation. The "0-"
    // prefix sorts the new file onto photos/' first page: the seeded
    // photos/ objects plus uploads from the other tests in this spec can
    // push photos/ past the 5-item page size, and the listing refresh
    // after an upload only returns the first page.
    await page.getByRole("button", { name: "Load more" }).click();
    await page.getByRole("link", { name: /photos/ }).click();
    await expect(
      page.getByRole("navigation", { name: "Breadcrumbs" }),
    ).toContainText("photos");
    const fileName = `0-mobile upload check ${Date.now()}.txt`;
    await page.locator('input[type="file"]').setInputFiles({
      name: fileName,
      mimeType: "text/plain",
      buffer: Buffer.from("mobile upload check"),
    });
    await expect(page.getByText(`Uploaded ${fileName}`)).toBeVisible();
    await expect(
      page.locator("li.gambol-list-item", { hasText: fileName }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("long file names truncate at 375px with no horizontal scroll", async ({
    page,
    context,
  }) => {
    await startSignedIn(page, context);
    await page.setViewportSize(MOBILE_VIEWPORT);

    // US2 sc.6 / edge case: names with spaces and special characters stay
    // reachable at 375px without breaking the layout.
    await page.getByRole("link", { name: /docs/ }).click();
    await expect(
      page.getByRole("navigation", { name: "Breadcrumbs" }),
    ).toContainText("docs");
    const specialRow = page.locator("li.gambol-list-item", {
      hasText: "my file #1?.txt",
    });
    await expect(specialRow).toBeVisible();
    await expect(
      specialRow.getByRole("button", { name: "Actions for my file #1?.txt" }),
    ).toBeInViewport();
    await expectNoHorizontalOverflow(page);

    // A genuinely long name truncates with an ellipsis inside its row
    // instead of widening the page: upload one at 375px and check the name
    // link ellipsizes (unique name per attempt, retry-safe). Upload into
    // photos/ for the same page-size reasons as the toolbar test. The
    // upload refresh returns only the first page, and uploads from the
    // other tests in this spec can push the new row (and delete-me-cancel)
    // past the 5-item page size, so load the rest of the listing first —
    // the row count is always > 5 once the upload lands, so Load more is
    // always present.
    await page.getByRole("link", { name: "Home" }).click();
    await page.getByRole("button", { name: "Load more" }).click();
    await page.getByRole("link", { name: /photos/ }).click();
    await expect(
      page.getByRole("navigation", { name: "Breadcrumbs" }),
    ).toContainText("photos");
    const longName = `a-very-long-file-name-that-wraps-onto-multiple-lines-when-rendered-on-a-375px-phone-screen-${Date.now()}.txt`;
    await page.locator('input[type="file"]').setInputFiles({
      name: longName,
      mimeType: "text/plain",
      buffer: Buffer.from("long name"),
    });
    await expect(page.getByText(`Uploaded ${longName}`)).toBeVisible();
    await page.getByRole("button", { name: "Load more" }).click();
    const longRow = page.locator("li.gambol-list-item", { hasText: longName });
    await expect(longRow).toBeVisible();
    const nameLink = longRow.getByRole("link", { name: longName });
    await expect(nameLink).toBeVisible();
    await expectTruncated(page, nameLink);
    // The truncated name leaves the row's size and menu trigger on screen.
    await expect(longRow.getByText("9 B", { exact: true })).toBeInViewport({
      ratio: 1,
    });
    await expect(
      longRow.getByRole("button", { name: `Actions for ${longName}` }),
    ).toBeInViewport({ ratio: 1 });
    await expectNoHorizontalOverflow(page);
  });

  test("a mount from a long-named sharer keeps its folder name readable at 375px", async ({
    page,
    context,
  }) => {
    // rowan receives a long-named folder from the 28-character username
    // (seeded in e2eServer.ts); his root lists only that mount.
    await context.addCookies([
      { ...BROWSE_SESSION_COOKIE, value: "rowan-session" },
    ]);
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.goto("/files");
    await expectSignedInAs(page, "rowan");

    // The name and the "Shared by" label share the row: neither crowds
    // the other out, the label truncates inside the row's text column
    // rather than spilling past it, and the page never widens.
    const mountRow = page.locator("li.gambol-list-item", {
      hasText: `Shared by ${LONG_USERNAME}`,
    });
    const name = mountRow.getByText("quarterly-planning-documents", {
      exact: true,
    });
    await expect(name).toBeVisible();
    expect((await name.boundingBox())!.width).toBeGreaterThanOrEqual(64);
    const badge = mountRow.locator(".gambol-badge");
    await expect(badge).toBeVisible();
    const bodyBox = (await mountRow
      .locator(".gambol-list-body")
      .boundingBox())!;
    const badgeBox = (await badge.boundingBox())!;
    expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(
      bodyBox.x + bodyBox.width,
    );
    await expectNoHorizontalOverflow(page);

    // The mount still opens from its row.
    await mountRow.getByRole("link").click();
    await expect(page).toHaveURL(/space=shared/);
    await expect(page.getByText("agenda.txt", { exact: true })).toBeVisible();
  });

  test("deep breadcrumbs wrap at 375px with no horizontal scroll", async ({
    page,
    context,
  }) => {
    await startSignedIn(page, context);
    await page.setViewportSize(MOBILE_VIEWPORT);

    // A deep chain: docs → reports → 2026 → q1 → quarterly (seeded in
    // e2eServer.ts as users/alice/docs/reports/2026/q1/quarterly/summary.txt;
    // the mock derives each folder level from the key). Five levels deep so
    // the trail is wider than 375px on any renderer font — the wrap below
    // must not depend on font metrics. Each folder link navigates in turn.
    for (const segment of ["docs", "reports", "2026", "q1", "quarterly"]) {
      await page.getByRole("link", { name: segment }).click();
      await expect(
        page.getByRole("navigation", { name: "Breadcrumbs" }),
      ).toContainText(segment);
    }

    // Every segment of the trail is present, from the space root down.
    const crumbs = page.getByRole("navigation", { name: "Breadcrumbs" });
    for (const segment of [
      "Home",
      "docs",
      "reports",
      "2026",
      "q1",
      "quarterly",
    ]) {
      await expect(crumbs).toContainText(segment);
    }

    // The trail wraps onto multiple lines instead of scrolling internally
    // (a nowrap + overflow-x: auto trail would clip at 375px): the ol
    // shows every crumb, its content never overflows its own box ...
    const metrics = await crumbs.locator("ol").evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        height: el.getBoundingClientRect().height,
        crumbHeight: el.firstElementChild!.getBoundingClientRect().height,
        flexWrap: style.flexWrap,
      };
    });
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
    expect(metrics.flexWrap).toBe("wrap");
    // ... and it really wrapped: the trail is taller than one crumb row.
    expect(metrics.height).toBeGreaterThan(metrics.crumbHeight * 1.5);
    await expectNoHorizontalOverflow(page);
  });

  test("no horizontal overflow on /files at 375, 768 and 1280", async ({
    page,
    context,
  }) => {
    await startSignedIn(page, context);

    // FR-009: the files screen must not scroll horizontally at any
    // supported width, in either theme.
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 768, height: 1024 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(page.getByText("archive.zip")).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }
  });
});

test.describe("User Story 3 - admin screen rendered for mobile", () => {
  /**
   * A row in the invites table whose username cell contains the given text
   * exactly. Matches the username's own nested span (the cell also carries
   * stacked metadata below the breakpoints, so its accessible name is the
   * concatenation, not the bare username).
   *
   * @param page - the page
   * @param text - the exact username
   * @returns the matching row locator
   */
  function inviteRow(page: Page, text: string) {
    return page.getByRole("table", { name: "Invites" }).locator("tbody tr", {
      has: page.getByRole("cell").getByText(text, { exact: true }),
    });
  }

  /**
   * A row in the users table whose username cell contains the given text
   * exactly (see {@link inviteRow} for the nested-span rationale).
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
   * Start signed in as the pre-seeded admin at 375px and open /admin.
   *
   * @param page - the page
   * @param context - the browser context
   */
  async function startAdmin(
    page: Page,
    context: BrowserContext,
  ): Promise<void> {
    await context.addCookies([ADMIN_SESSION_COOKIE]);
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.goto("/admin");
    await expect(
      page.getByRole("heading", { name: "User management" }),
    ).toBeVisible();
  }

  /**
   * Create an invite through the admin UI form, mirroring admin.spec's
   * createInvite (fills Username/Bucket/Prefix, submits the form).
   *
   * @param page - the page
   * @param username - the invitee username
   */
  async function createInvite(page: Page, username: string): Promise<void> {
    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Bucket").fill("jivedrive-prod");
    await page.getByLabel("Prefix").fill(`users/${username}/`);
    await page.getByRole("button", { name: "Create invite link" }).click();
  }

  /**
   * A username unique to this test attempt. This block creates its own
   * invites so it never collides with admin.spec's erin/felix/grace/hazel
   * or the seeded carol/dave/ina; the Date.now() suffix plus the retry
   * suffix keeps retries (same in-memory server database) unique too.
   *
   * @param base - the readable base username
   * @param testInfo - test info providing the retry count
   * @returns the attempt-unique username
   */
  function testUsername(base: string, testInfo: TestInfo): string {
    const ts = Date.now();
    return testInfo.retry > 0
      ? `${base}-${ts}-r${testInfo.retry}`
      : `${base}-${ts}`;
  }

  test("at 375px an invite row stacks the role under the username and shows icon-only Re-send/Cancel buttons", async ({
    page,
    context,
  }, testInfo) => {
    await startAdmin(page, context);

    // A row owned by this spec: create the invite through the UI form.
    const username = testUsername("ursula", testInfo);
    await createInvite(page, username);
    const row = inviteRow(page, username);
    await expect(row).toBeVisible();

    // FR-007 / US3 sc.1: Re-send and Cancel are icon buttons with
    // accessible names identical to today's labels; below 48rem the text
    // label span is hidden and the icon svg shows.
    for (const action of ["Re-send", "Cancel"]) {
      const button = row.getByRole("button", { name: action });
      await expect(button).toBeVisible();
      await expect(button.locator("svg")).toBeVisible();
      await expect(button.getByText(action, { exact: true })).toBeHidden();
    }

    // FR-006 / US3 sc.1: below 48rem the role renders as a secondary line
    // under the username (the username cell is the row's first cell)...
    const usernameCell = row.locator("td").first();
    await expect(
      usernameCell.getByText("Member", { exact: true }),
    ).toBeVisible();

    // ... while the Role column cell itself is hidden below 48rem...
    await expect(
      row.getByRole("cell", { name: "Member", exact: true }),
    ).toBeHidden();

    // ... and returns to its column above 48rem (FR-006).
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(
      row.getByRole("cell", { name: "Member", exact: true }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("an invite row stacks bucket/prefix and expiry under the username below 48rem and returns them to their columns at 1024px", async ({
    page,
    context,
  }, testInfo) => {
    await startAdmin(page, context);

    const username = testUsername("ursula", testInfo);
    await createInvite(page, username);
    const row = inviteRow(page, username);
    await expect(row).toBeVisible();

    const usernameCell = row.locator("td").first();
    const stackedPrefix = usernameCell.getByText(
      `jivedrive-prod / users/${username}/`,
      { exact: true },
    );
    const stackedExpiry = usernameCell.getByText(
      /^Expires \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
    );

    // FR-006 / US3 sc.2: below 48rem (375px) bucket/prefix and expiry
    // render as secondary lines under the username while their columns are
    // hidden.
    await expect(stackedPrefix).toBeVisible();
    await expect(stackedExpiry).toBeVisible();
    await expect(
      row.getByRole("cell", {
        name: `jivedrive-prod / users/${username}/`,
        exact: true,
      }),
    ).toBeHidden();

    // Above 48rem they return to their own columns and the stacked lines
    // hide again (one DOM tree, CSS-only relocation per research R3).
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(
      row.getByRole("cell", {
        name: `jivedrive-prod / users/${username}/`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      row.getByRole("cell", {
        name: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
        exact: true,
      }),
    ).toBeVisible();
    await expect(stackedPrefix).toBeHidden();
    await expect(stackedExpiry).toBeHidden();
    await expectNoHorizontalOverflow(page);
  });

  test("at 375px a user row stacks role, bucket/prefix and created under the username with a Remove icon button", async ({
    page,
    context,
  }) => {
    await startAdmin(page, context);

    // alice is a stable seeded user no other spec removes (admin.spec's
    // removal target is frank; US4 owns a dedicated user).
    const row = userRow(page, "alice");
    await expect(row).toBeVisible();

    // US3 sc.3 / FR-006: below 48rem role, bucket/prefix and created all
    // render as secondary lines in the username cell.
    const usernameCell = row.locator("td").first();
    await expect(
      usernameCell.getByText("Member", { exact: true }),
    ).toBeVisible();
    await expect(
      usernameCell.getByText("jivedrive-prod / users/alice/", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      usernameCell.getByText(/^Created \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
    ).toBeVisible();

    // US3 sc.3 / FR-007: Remove is an icon button with the accessible name
    // "Remove", icon-only below 48rem (label hidden, icon visible).
    const remove = row.getByRole("button", { name: "Remove" });
    await expect(remove).toBeVisible();
    await expect(remove.locator("svg")).toBeVisible();
    await expect(remove.getByText("Remove", { exact: true })).toBeHidden();
    await expectNoHorizontalOverflow(page);
  });

  test("tapping the Remove icon at 375px opens the confirmation dialog and Cancel closes it", async ({
    page,
    context,
  }) => {
    await startAdmin(page, context);

    const row = userRow(page, "alice");
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Remove" }).click();

    // US3 sc.4: the confirmation dialog opens and behaves exactly as today
    // (same alertdialog, wording and controls).
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("alice");
    await expect(dialog).toContainText("left untouched");

    // Cancel closes it and nobody is removed (removal completes in US4).
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(userRow(page, "alice")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("re-send and cancel work from the icon-only buttons at 375px", async ({
    page,
    context,
  }, testInfo) => {
    await startAdmin(page, context);

    const username = testUsername("ursula", testInfo);
    await createInvite(page, username);
    const row = inviteRow(page, username);
    await expect(row).toBeVisible();

    // The generated-link card shows the fresh invite link.
    const linkInput = page.locator("input[readonly]");
    await expect(linkInput).toHaveValue(/\/register\?token=/);
    const original = (await linkInput.inputValue()).trim();

    // US3 sc.1: re-send from the icon button issues a fresh token/link.
    await row.getByRole("button", { name: "Re-send" }).click();
    await expect(linkInput).not.toHaveValue(original);
    const resent = (await linkInput.inputValue()).trim();
    expect(resent).toMatch(/^http:\/\/localhost:5173\/register\?token=/);
    expect(resent).not.toBe(original);
    await expect(inviteRow(page, username)).toContainText("pending");

    // US3 sc.1: cancel from the icon button removes the row with feedback.
    await row.getByRole("button", { name: "Cancel" }).click();
    await expect(
      page.getByText(new RegExp(`Invite for "${username}" cancelled`)),
    ).toBeVisible();
    await expect(inviteRow(page, username)).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });

  test("no horizontal overflow on /admin at 375, 768 and 1280", async ({
    page,
    context,
  }) => {
    await startAdmin(page, context);

    // FR-009 / US3 sc.5: the admin screen must not scroll horizontally at
    // any supported width (both tables have rows: seeded invites/users).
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

  test.describe("on a touch screen", () => {
    // Touch emulation matches (pointer: coarse), so Gambol's touch density
    // applies: normal controls are at least 44px tall.
    test.use({ hasTouch: true });

    test("admin action icon buttons are at least 44px tall at 375px", async ({
      page,
      context,
    }, testInfo) => {
      await startAdmin(page, context);

      // Re-send and Cancel on an invite row owned by this spec (claimed
      // invites have no actions; the seeded invites are mutable by other
      // specs, so never measure on carol/dave/ina).
      const username = testUsername("ursula", testInfo);
      await createInvite(page, username);
      const inviteRowLocator = inviteRow(page, username);
      await expect(inviteRowLocator).toBeVisible();
      for (const action of ["Re-send", "Cancel"]) {
        const button = inviteRowLocator.getByRole("button", { name: action });
        await expect(button).toBeVisible();
        const box = await button.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }

      // Every action on a stable user row (alice).
      for (const action of [
        "Rebuild search index",
        "Reset passkeys",
        "Remove",
      ]) {
        const button = userRow(page, "alice").getByRole("button", {
          name: action,
        });
        await expect(button).toBeVisible();
        const box = await button.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }
      await expectNoHorizontalOverflow(page);
    });
  });
});

test.describe("User Story 4 - dialogs and auth screens verified on mobile", () => {
  /**
   * Start signed in as alice with the pre-seeded session (no WebAuthn
   * ceremony) and open /files at 375px.
   *
   * @param page - the page
   * @param context - the browser context
   */
  async function startSignedIn(
    page: Page,
    context: BrowserContext,
  ): Promise<void> {
    await context.addCookies([BROWSE_SESSION_COOKIE]);
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.goto("/files");
    await expectSignedInAs(page, "alice");
  }

  /**
   * From /files, load the rest of the root listing and open photos/ (it
   * sorts onto the second page), following delete.spec's openPhotos
   * pattern.
   *
   * @param page - the page
   * @param context - the browser context
   */
  async function openPhotos(
    page: Page,
    context: BrowserContext,
  ): Promise<void> {
    await startSignedIn(page, context);
    await page.getByRole("button", { name: "Load more" }).click();
    await page.getByRole("link", { name: /photos/ }).click();
    await expect(
      page.getByRole("navigation", { name: "Breadcrumbs" }),
    ).toContainText("photos");
  }

  /**
   * Start signed in as the pre-seeded admin and open /admin at 375px.
   *
   * @param page - the page
   * @param context - the browser context
   */
  async function startAdmin(
    page: Page,
    context: BrowserContext,
  ): Promise<void> {
    await context.addCookies([ADMIN_SESSION_COOKIE]);
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.goto("/admin");
    await expect(
      page.getByRole("heading", { name: "User management" }),
    ).toBeVisible();
  }

  /**
   * Assert that an open dialog shows as Gambol's phone bottom sheet: fully
   * on screen, the full viewport width and resting on the bottom edge,
   * with nothing scrolling horizontally. Polls past the slide-up entrance.
   *
   * @param page - the page
   * @param dialog - the open dialog
   */
  async function expectBottomSheet(page: Page, dialog: Locator): Promise<void> {
    await expect(dialog).toBeInViewport({ ratio: 1 });
    const viewport = page.viewportSize()!;
    await expect
      .poll(async () => {
        const box = await dialog.boundingBox();
        return (
          box !== null &&
          Math.round(box.x) === 0 &&
          Math.round(box.width) === viewport.width &&
          Math.abs(box.y + box.height - viewport.height) <= 1
        );
      })
      .toBe(true);
    await expectNoHorizontalOverflow(page);
  }

  test("the share dialog at 375px is a fully usable bottom sheet with icon actions, in both themes", async ({
    page,
    context,
  }) => {
    await startSignedIn(page, context);

    // data.csv sorts onto the first page of the seeded root listing, and
    // sharing only generates a read-only link (no mutation).
    await chooseRowAction(
      page.locator("li.gambol-list-item", { hasText: "data.csv" }),
      "Share",
    );
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("data.csv");
    // Below 48rem a Gambol dialog is a bottom sheet: full width, fully on
    // screen and resting on the bottom edge.
    await expectBottomSheet(page, dialog);
    await expect(dialog.getByLabel("Share link")).toHaveValue(
      SHORT_LINK_PATTERN,
    );
    const weekLink = await dialog.getByLabel("Share link").inputValue();

    // US4 sc.1: every control is visible and usable at 375px.
    const expiry = dialog.getByLabel("Link expires in");
    await expect(expiry).toBeVisible();
    await expect(dialog.getByLabel("Share link")).toBeVisible();
    const copyButton = dialog.getByRole("button", { name: "Copy link" });
    const doneButton = dialog.getByRole("button", { name: "Done" });
    await expect(copyButton).toBeVisible();
    await expect(doneButton).toBeVisible();

    // The expiry select is usable: changing it regenerates the link.
    await expiry.selectOption({ label: "1 hour" });
    await expect(dialog.getByLabel("Share link")).toHaveValue(
      SHORT_LINK_PATTERN,
    );
    expect(await dialog.getByLabel("Share link").inputValue()).not.toBe(
      weekLink,
    );

    // FR-004: copy and done carry icons while keeping their accessible
    // names (the icons are decorative, the text still names the buttons).
    await expect(copyButton.locator("svg")).toBeVisible();
    await expect(doneButton.locator("svg")).toBeVisible();

    // Copy is usable: the clipboard receives exactly the generated link.
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: "http://localhost:5173",
    });
    const link = await dialog.getByLabel("Share link").inputValue();
    await copyButton.click();
    await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(link);

    // The expiry note sits above the footer's Done button with clear
    // space, never under or against it (even with the copied alert
    // showing); Copy sits on the link field, above the note.
    const note = dialog.getByText("Anyone with this link can download");
    await expect(note).toBeVisible();
    const noteBox = (await note.boundingBox())!;
    const copiedBox = (await dialog
      .getByRole("button", { name: "Copied" })
      .boundingBox())!;
    expect(copiedBox.y + copiedBox.height).toBeLessThanOrEqual(noteBox.y);
    const doneBox = (await doneButton.boundingBox())!;
    expect(noteBox.y + noteBox.height + 12).toBeLessThanOrEqual(doneBox.y);

    // Done closes the dialog; the open dialog never scrolls horizontally.
    await doneButton.click();
    await expect(dialog).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    // SC-002: the dialog is also open at 375px in the dark theme with no
    // overflow (sharing is read-only, so the same file is safe to reopen).
    await page.emulateMedia({ colorScheme: "dark" });
    await chooseRowAction(
      page.locator("li.gambol-list-item", { hasText: "data.csv" }),
      "Share",
    );
    await expect(dialog).toContainText("data.csv");
    await expect(dialog.getByLabel("Share link")).toHaveValue(
      SHORT_LINK_PATTERN,
    );
    await expectNoHorizontalOverflow(page);
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("the delete dialog at 375px cancels without deleting, confirms the delete, and stays scroll-free in both themes", async ({
    page,
    context,
  }) => {
    await openPhotos(page, context);

    // Self-seeded target: upload a unique file so every attempt (including
    // a CI retry after a completed delete) starts from a known state. The
    // "0-" prefix keeps it on photos/' first page after the upload refresh
    // (the listing refresh only returns the first page).
    const fileName = `0-responsive-delete-${Date.now()}.txt`;
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: fileName,
      mimeType: "text/plain",
      buffer: Buffer.from("delete me"),
    });
    await expect(page.getByText(`Uploaded ${fileName}`)).toBeVisible();
    const row = page.locator("li.gambol-list-item", { hasText: fileName });
    await expect(row).toBeVisible();

    // US4 sc.2: the dialog opens with usable Cancel/Delete actions, as a
    // bottom sheet below 48rem.
    await chooseRowAction(row, "Delete");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(fileName);
    await expectBottomSheet(page, dialog);
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    const confirmDelete = dialog.getByRole("button", { name: "Delete" });
    await expect(cancel).toBeVisible();
    await expect(confirmDelete).toBeVisible();

    // FR-004: cancel and delete carry icons with unchanged names.
    await expect(cancel.locator("svg")).toBeVisible();
    await expect(confirmDelete.locator("svg")).toBeVisible();

    // Cancel closes the dialog without any request: the row stays.
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Confirming deletes: reopen the dialog, click Delete, the row
    // disappears from the listing.
    await chooseRowAction(row, "Delete");
    await expect(dialog).toContainText(fileName);
    await confirmDelete.click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toHaveCount(0);

    // SC-002: the dialog is also open at 375px in the dark theme with no
    // overflow. 0-responsive-overwrite.txt is a stable object no spec ever
    // deletes (the overwrite flow only replaces its content) and its "0-"
    // prefix keeps it on photos/' first page even as the other tests in
    // this spec accumulate uploads; Cancel leaves it untouched.
    await page.emulateMedia({ colorScheme: "dark" });
    const stableRow = page.locator("li.gambol-list-item", {
      hasText: "0-responsive-overwrite.txt",
    });
    await expect(stableRow).toBeVisible();
    await chooseRowAction(stableRow, "Delete");
    await expect(dialog).toContainText("0-responsive-overwrite.txt");
    await expectNoHorizontalOverflow(page);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test.describe("on a touch screen", () => {
    // Touch emulation matches (pointer: coarse), so Gambol's touch density
    // applies: normal controls and list rows are at least 44px tall.
    test.use({ hasTouch: true });

    test("the move dialog at 375px cancels without moving, moves on confirm, and stays scroll-free in both themes", async ({
      page,
      context,
    }) => {
      // Milo's move-responsive/ tree is dedicated to this test (seeded in
      // e2eServer.ts); a unique file per attempt keeps retries safe.
      await context.addCookies([MILO_SESSION_COOKIE]);
      await page.setViewportSize(MOBILE_VIEWPORT);
      const fileName = `responsive-move-${Date.now()}.txt`;
      const uploadRes = await page.request.post("/api/files/upload-url", {
        data: {
          folder: "move-responsive/",
          fileName,
          overwrite: false,
          space: "own",
        },
      });
      expect(uploadRes.status()).toBe(200);
      const { url } = (await uploadRes.json()) as { url: string };
      expect((await page.request.put(url, { data: "move me" })).status()).toBe(
        200,
      );
      await page.goto("/files?prefix=move-responsive%2F");
      await expectSignedInAs(page, "milo");
      const row = page.locator("li.gambol-list-item", { hasText: fileName });
      await expect(row).toBeVisible();

      // The dialog opens as a bottom sheet with a usable folder list and
      // Cancel/Move here; a folder row is its name button's hit area.
      await chooseRowAction(row, "Move");
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText(fileName);
      await expectBottomSheet(page, dialog);
      const cancel = dialog.getByRole("button", { name: "Cancel" });
      const moveHere = dialog.getByRole("button", { name: "Move here" });
      const folders = dialog.getByRole("list", { name: "Folders" });
      const dest = folders.getByRole("button", { name: "Dest", exact: true });
      const destRow = folders
        .getByRole("listitem")
        .filter({ hasText: /^\s*Dest\s*$/ });
      for (const control of [cancel, moveHere, destRow]) {
        await expect(control).toBeVisible();
        expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(
          44,
        );
      }
      await expect(cancel.locator("svg")).toBeVisible();
      await expect(moveHere.locator("svg")).toBeVisible();
      await expectNoHorizontalOverflow(page);

      // Cancel closes the dialog without moving: the row stays.
      await cancel.click();
      await expect(dialog).toHaveCount(0);
      await expect(row).toBeVisible();

      // Dark theme: reopen, move into Dest; the row leaves the listing.
      await page.emulateMedia({ colorScheme: "dark" });
      await chooseRowAction(row, "Move");
      await expect(dialog).toContainText(fileName);
      await expectNoHorizontalOverflow(page);
      await dest.click();
      await expect(moveHere).toBeEnabled();
      await moveHere.click();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.getByText(`Moved "${fileName}" to move-responsive/Dest`),
      ).toBeVisible();
      await expect(row).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
    });
  });

  test("the overwrite confirmation at 375px skips without replacing, replaces on confirm, and stays scroll-free in both themes", async ({
    page,
    context,
  }) => {
    await openPhotos(page, context);

    const row = page.locator("li.gambol-list-item", {
      hasText: "0-responsive-overwrite.txt",
    });
    await expect(row).toBeVisible();

    // Self-healing baseline: the object's content is unknown on a retry
    // (the replace step below mutates it), so first restore the seeded
    // "v1" state. The name exists in every state, so uploading "v1"
    // always opens the confirmation; Replace keeps the row listed.
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: "0-responsive-overwrite.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("v1"),
    });
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("0-responsive-overwrite.txt");
    await expect(dialog).toContainText("already exists");
    await dialog.getByRole("button", { name: "Replace" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByText("Uploaded 0-responsive-overwrite.txt"),
    ).toBeVisible();

    // The object exists: uploading the same name is refused until the
    // user confirms (US4 sc.3).
    await fileInput.setInputFiles({
      name: "0-responsive-overwrite.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("v1"),
    });
    await expect(dialog).toContainText("0-responsive-overwrite.txt");
    await expect(dialog).toContainText("already exists");
    const skip = dialog.getByRole("button", { name: "Skip" });
    const replace = dialog.getByRole("button", { name: "Replace" });
    await expect(skip).toBeVisible();
    await expect(replace).toBeVisible();

    // FR-004: skip and replace carry icons.
    await expect(skip.locator("svg")).toBeVisible();
    await expect(replace.locator("svg")).toBeVisible();

    // Skip keeps the stored object: the name is still listed.
    await skip.click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Confirming replaces the object: success feedback.
    await fileInput.setInputFiles({
      name: "0-responsive-overwrite.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("a longer replacement version"),
    });
    await expect(dialog).toContainText("already exists");
    await replace.click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByText("Uploaded 0-responsive-overwrite.txt"),
    ).toBeVisible();

    // SC-002: the confirmation is also open at 375px in the dark theme
    // with no overflow. The object now holds the replacement, so the same
    // name still triggers the confirmation; Skip leaves it in place.
    await page.emulateMedia({ colorScheme: "dark" });
    await fileInput.setInputFiles({
      name: "0-responsive-overwrite.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("a longer replacement version"),
    });
    await expect(dialog).toContainText("already exists");
    await expectNoHorizontalOverflow(page);
    await dialog.getByRole("button", { name: "Skip" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("the remove confirmation at 375px cancels without removing, removes on confirm, and stays scroll-free in both themes", async ({
    page,
    context,
    browser,
  }) => {
    await startAdmin(page, context);

    // Self-seeded target: register a dedicated user for this attempt via
    // the admin invite API + the register page (the same path admin.spec
    // uses to claim invites). The name is unique per attempt, so a retry
    // never finds the previous attempt's user already removed, and the
    // two repetitions of --repeat-each never collide on one target. The
    // seeded users (alice, admin, rosa, gina, ...) stay untouched.
    const username = `rosa-${Date.now()}`;
    const created = await page.request.post("/api/admin/invites", {
      data: {
        username,
        bucket: "jivedrive-prod",
        prefix: `users/${username}/`,
      },
    });
    expect(created.status()).toBe(201);
    const inviteLink = ((await created.json()) as { link: string }).link;
    const invitee = await browser.newContext();
    const inviteePage = await invitee.newPage();
    await enableVirtualAuthenticator(invitee, inviteePage);
    await inviteePage.goto(inviteLink);
    await inviteePage.getByRole("button", { name: "Create passkey" }).click();
    await expect(inviteePage).toHaveURL(/\/files/);
    await invitee.close();
    // Reload the users table so the freshly registered user appears.
    await page.reload();

    const row = page.getByRole("table", { name: "Users" }).locator("tbody tr", {
      has: page.getByRole("cell").getByText(username, { exact: true }),
    });
    await expect(row).toBeVisible();

    // US4 sc.4: the confirmation dialog opens with usable Cancel/Remove.
    await row.getByRole("button", { name: "Remove" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(username);
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    const remove = dialog.getByRole("button", { name: "Remove" });
    await expect(cancel).toBeVisible();
    await expect(remove).toBeVisible();

    // FR-004: cancel and remove carry octicons with unchanged names.
    await expect(cancel.locator("svg")).toBeVisible();
    await expect(remove.locator("svg")).toBeVisible();

    // Cancel closes the dialog without removing: the row stays.
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Confirming removes: explicit feedback and the row disappears.
    await row.getByRole("button", { name: "Remove" }).click();
    await expect(dialog).toContainText(username);
    await remove.click();
    await expect(
      page.getByText(new RegExp(`Removed user "${username}"`)),
    ).toBeVisible();
    await expect(row).toHaveCount(0);

    // SC-002: the confirmation is also open at 375px in the dark theme
    // with no overflow. gina is a stable seeded user no spec removes;
    // Cancel leaves her in place.
    await page.emulateMedia({ colorScheme: "dark" });
    const stableRow = page
      .getByRole("table", { name: "Users" })
      .locator("tbody tr", {
        has: page.getByRole("cell").getByText("gina", { exact: true }),
      });
    await expect(stableRow).toBeVisible();
    await stableRow.getByRole("button", { name: "Remove" }).click();
    await expect(dialog).toContainText("gina");
    await expectNoHorizontalOverflow(page);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("the sign-in page is centred with every control reachable at 375, 768 and 1280", async ({
    page,
  }) => {
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 768, height: 1024 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      const card = page.getByRole("region", { name: "Sign in" });
      await expect(card).toBeVisible();

      // US4 sc.5: the card is centred horizontally (measured against the
      // content width so a classic vertical scrollbar cannot skew it).
      const metrics = await card.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return {
          centre: box.left + box.width / 2,
          viewport: document.documentElement.clientWidth,
        };
      });
      expect(
        Math.abs(metrics.centre - metrics.viewport / 2),
        `card not centred at ${viewport.width}px`,
      ).toBeLessThan(2);

      // Every control is reachable: the token-gated sign-in page (US1,
      // FR-001/FR-002) offers a single path — the primary username-less
      // passkey button. Registration happens via a full invite link on
      // /register, so there is no in-page register link, no username input
      // and no "First time?" fallback form. The ceremony is not triggered
      // here: this context has no credential.
      await expect(
        page.getByRole("button", { name: "Sign in with passkey" }),
      ).toBeVisible();
      await expect(page.getByLabel("Username")).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "First time? Use your username" }),
      ).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
    }
  });

  test("the register page with an invite token shows the invite details at 375, 768 and 1280", async ({
    page,
  }) => {
    // invite-vera is seeded in e2eServer as a dedicated pending invite for
    // this sweep (auth.spec claims invite-carol, so vera stays pending:
    // the sweep never clicks Create passkey).
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 768, height: 1024 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto("/register?token=invite-vera");

      // US4 sc.6: the invite details render - username prefilled, bucket
      // and prefix badges - plus the Create passkey button, all usable
      // with no horizontal scroll.
      await expect(page.getByLabel("Your username")).toHaveValue("vera");
      await expect(page.getByText("Bucket: jivedrive-prod")).toBeVisible();
      await expect(page.getByText("Prefix: users/vera/")).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Create passkey" }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }
  });
});

test.describe("rclone sync settings rendered for mobile", () => {
  // Touch emulation matches (pointer: coarse), so Gambol's touch density
  // applies: 44px controls, 36px for the small code-block copy buttons.
  test.use({ hasTouch: true });

  test("no horizontal overflow on /settings with the one-time key panel open at 375, 768 and 1280", async ({
    page,
    context,
  }, testInfo) => {
    // The long-named user owns this check (the sync spec uses its own
    // users), so the key created here never counts against another
    // spec's limit; it is revoked at the end.
    await context.addCookies([LONG_USERNAME_SESSION_COOKIE]);
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.goto("/settings");
    await expect(
      page.getByRole("heading", { name: "Sync with rclone" }),
    ).toBeVisible();

    const label = `responsive-r${testInfo.retry}-${Date.now()}`;
    await page.getByLabel("Key label").fill(label);
    await page.getByRole("button", { name: "Create key" }).click();
    const panel = page.getByRole("region", { name: "New sync key" });
    await expect(panel).toBeVisible();
    // At 375px the panel opens below the fold: it is scrolled into view
    // with focus on its heading.
    const panelHeading = panel.getByRole("heading", { name: /created$/ });
    await expect(panelHeading).toBeFocused();
    await expect(panelHeading).toBeInViewport();

    for (const viewport of [
      { width: 375, height: 667 },
      { width: 768, height: 1024 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(
        panel.getByLabel("rclone config", { exact: true }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);
      for (const [control, minHeight] of [
        [panel.getByRole("button", { name: "Copy rclone config" }), 36],
        [panel.getByRole("button", { name: "Copy secret access key" }), 44],
        [panel.getByRole("button", { name: "I've saved it" }), 44],
      ] as const) {
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(minHeight);
      }
    }

    await panel.getByRole("button", { name: "I've saved it" }).click();
    const row = page
      .getByRole("table", { name: "Sync keys" })
      .locator("tbody tr", { hasText: label });
    await row.getByRole("button", { name: `Revoke key ${label}` }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Revoke key", exact: true })
      .click();
    await expect(page.getByText(`Revoked key "${label}"`)).toBeVisible();
  });
});
