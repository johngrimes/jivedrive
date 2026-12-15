import { expect } from "@playwright/test";
import type { Download, Locator, Page } from "@playwright/test";

/** The stub OpenID provider the e2e server runs (see e2eServer.ts). */
export const STUB_ISSUER = "http://localhost:5297/t/e2e/e/drive";

/**
 * The display name the stub provider publishes in its discovery document
 * (see e2eServer.ts), which the sign-in page shows.
 */
export const STUB_PROVIDER_NAME = "Stub Family";

/** The name of the sign-in link when the provider has a display name. */
export const SIGN_IN_LINK_NAME = `Sign in with ${STUB_PROVIDER_NAME}`;

/**
 * Sign in through the stub OpenID provider standing in for Signet: open
 * the sign-in page, follow the "Sign in with <provider>" link (named from
 * the stub's discovery `display_name`), and complete the
 * stub's form as the given username. The stub reports the subject
 * `stub-<username>` unless another is given, and redirects back to the
 * app's callback.
 *
 * @param page - the page
 * @param username - the provider's `preferred_username`
 * @param subject - the provider's `sub`; defaults to `stub-<username>`
 */
export async function signInWithProvider(
  page: Page,
  username: string,
  subject?: string,
): Promise<void> {
  await page.goto("/");
  await page.getByRole("link", { name: SIGN_IN_LINK_NAME }).click();
  await expect(page).toHaveURL(new RegExp(`^${STUB_ISSUER}/authorize`));
  await page.getByLabel("Username").fill(username);
  if (subject) await page.getByLabel("Subject").fill(subject);
  await page.getByRole("button", { name: "Continue" }).click();
}

/**
 * Assert that the header shows the signed-in user. The username is the
 * sign-out button's label (the header redesign made the button itself the
 * sign-in state indicator).
 *
 * @param page - the page
 * @param username - the expected username
 */
export async function expectSignedInAs(
  page: Page,
  username: string,
): Promise<void> {
  await expect(
    page.getByRole("button", { name: username, exact: true }),
  ).toBeVisible();
}

/**
 * Sign out via the header button (labelled with the username) and wait for
 * the sign-in state.
 *
 * @param page - the page
 * @param username - the signed-in username shown on the sign-out button
 */
export async function signOut(page: Page, username: string): Promise<void> {
  await page.getByRole("button", { name: username, exact: true }).click();
  // The header flips back to the signed-out state: the "Sign in" link is
  // visible and the username button is gone. Scoped to the header because
  // the sign-in page itself also carries a "Sign in" link (named after the
  // provider once it loads).
  await expect(
    page
      .getByRole("banner")
      .getByRole("link", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: username, exact: true }),
  ).toHaveCount(0);
}

/**
 * Assert that the page has no horizontal overflow at the current viewport.
 *
 * @param page - the page
 */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const hasOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );
  expect(hasOverflow).toBe(false);
}

/**
 * Choose an item from a listing or search row's "⋯" actions menu: open
 * the menu, then click the item with the given label.
 *
 * @param row - the row (an `li.gambol-list-item` locator) carrying the menu
 * @param label - the item's label, e.g. "Download"
 */
export async function chooseRowAction(
  row: Locator,
  label: string,
): Promise<void> {
  await row.getByRole("button", { name: /^Actions for / }).click();
  await row
    .getByRole("menu", { name: /^Actions for / })
    .getByRole("menuitem", { name: label, exact: true })
    .click();
}

/**
 * Read a Playwright download stream to a Buffer.
 *
 * @param stream - the download's readable stream
 * @returns the concatenated bytes
 */
export async function readStream(
  stream: NodeJS.ReadableStream,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

/**
 * Run a download click and capture the download it triggers. The app
 * opens the presigned URL in a new window (window.open); the mock S3
 * serves attachment disposition, so Chromium abandons the popup and
 * attributes the download to the original page. Race both attributions:
 * the download may be reported on the popup or on the main page.
 *
 * @param page - the page the download button lives on
 * @param click - performs the actual click
 * @returns the download the new window produced
 */
export async function downloadFromPopup(
  page: Page,
  click: () => Promise<void>,
): Promise<Download> {
  const popupPromise = page.waitForEvent("popup");
  const pageDownload = page.waitForEvent("download");
  await click();
  const popup = await popupPromise;
  return Promise.race([pageDownload, popup.waitForEvent("download")]);
}
