import { expect, test } from "@playwright/test";
import {
  SIGN_IN_LINK_NAME,
  STUB_PROVIDER_NAME,
  expectSignedInAs,
  signInWithProvider,
  signOut,
} from "./helpers";

test("a user signs in with the provider, signs out and signs back in", async ({
  page,
}) => {
  // Every response carries the hardened header set. The real page load
  // response is asserted here (CSP, frame/clickjacking, MIME-sniffing,
  // referrer and permission headers); the sign-in below then proves the
  // SPA still works under the CSP.
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  const csp = response?.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(response?.headers()["x-frame-options"]).toBe("DENY");
  expect(response?.headers()["x-content-type-options"]).toBe("nosniff");
  expect(response?.headers()["referrer-policy"]).toBe("same-origin");
  expect(response?.headers()["permissions-policy"]).toBe(
    "camera=(), microphone=(), geolocation=()",
  );

  // carol is seeded without a link: her first sign-in links her account
  // by username and lands her on her files. A retry finds her linked to
  // the same subject already, which signs her in just the same.
  await signInWithProvider(page, "carol");
  await expect(page).toHaveURL(/\/files/);
  await expectSignedInAs(page, "carol");

  await signOut(page, "carol");

  // Signing in again finds her by subject.
  await signInWithProvider(page, "carol");
  await expect(page).toHaveURL(/\/files/);
  await expectSignedInAs(page, "carol");
  await signOut(page, "carol");
});

test("a sign-in with no JiveDrive account is refused with a clear message", async ({
  page,
}) => {
  await signInWithProvider(page, "nobody");
  await expect(page).toHaveURL(/\/\?error=no_account/);
  await expect(page.getByRole("alert")).toContainText(
    "There is no JiveDrive account for this sign-in",
  );
  await expect(page.getByRole("alert")).toContainText("ask an administrator");
  // Still signed out, with the sign-in link there for another try.
  await expect(
    page.getByRole("link", { name: SIGN_IN_LINK_NAME }),
  ).toBeVisible();
  const me = await page.request.get("/auth/me");
  expect(await me.json()).toEqual({ user: null });
});

test("a username already linked to another account is refused", async ({
  page,
}) => {
  // lena is seeded linked to the subject stub-lena; someone else whose
  // provider username is also lena cannot take over her account.
  await signInWithProvider(page, "lena", "someone-else");
  await expect(page.getByRole("alert")).toContainText(
    "There is no JiveDrive account for this sign-in",
  );
});

test("the sign-in page names the provider from its discovery display_name", async ({
  page,
}) => {
  const provider = await page.request.get("/auth/provider");
  expect(await provider.json()).toEqual({ name: STUB_PROVIDER_NAME });

  await page.goto("/");
  await expect(
    page.getByText(
      `Use your ${STUB_PROVIDER_NAME} account to access your files`,
    ),
  ).toBeVisible();
  const link = page.getByRole("link", { name: SIGN_IN_LINK_NAME });
  await expect(link).toHaveAttribute("href", "/auth/oidc/login");
});

test("cancelling at the provider says so", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: SIGN_IN_LINK_NAME }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("alert")).toContainText("Sign-in was cancelled");
});

test("a callback this browser did not start is refused", async ({ page }) => {
  await page.goto("/auth/oidc/callback?code=forged&state=forged");
  await expect(page).toHaveURL(/\/\?error=login_expired/);
  await expect(page.getByRole("alert")).toContainText(
    "Your sign-in expired or was started elsewhere",
  );
});

test.describe("sign-in page by touch", () => {
  // Touch emulation matches (pointer: coarse), where Gambol sizes
  // controls for touch.
  test.use({ hasTouch: true });

  test("sign-in page is usable at mobile, tablet and desktop widths", async ({
    page,
  }) => {
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 768, height: 1024 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto("/?error=no_account");
      // A single sign-in path: the Sign in with <provider> link, with
      // any error shown above it. No username input, no passkey button.
      const signIn = page.getByRole("link", { name: SIGN_IN_LINK_NAME });
      await expect(signIn).toBeVisible();
      const box = await signIn.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(page.getByLabel("Username")).toHaveCount(0);
      // No horizontal scrolling at any supported width.
      const hasHorizontalOverflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      );
      expect(hasHorizontalOverflow, `overflow at ${viewport.width}px`).toBe(
        false,
      );
    }
  });
});
