import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers";

/**
 * Window marker proving the live-flip test never reloads or navigates: a
 * reload would wipe it. Declared on the real Window global (no cast).
 */
declare global {
  interface Window {
    __themeSpecMarker?: string;
  }
}

/**
 * Applied-theme canvas colours: Gambol's `--color-canvas` token
 * (`light-dark(#f9f5ec, #17130f)` in `frontend/src/design-system/tokens.css`),
 * which paints the root element's background, as the engine serialises it.
 * The token itself is not a useful signal because `getPropertyValue` returns
 * the unresolved `light-dark()` expression in both themes.
 */
const LIGHT_CANVAS = "rgb(249, 245, 236)";
const DARK_CANVAS = "rgb(23, 19, 15)";

/**
 * The pre-seeded e2e session cookie (same pattern as e2e/browse.spec.ts).
 * `/files` requires a session; `/` does not.
 */
const SESSION_COOKIE = {
  name: "jivedrive_session",
  value: "browse-session",
  url: "http://localhost:5173",
};

/** The root element's computed background color. */
async function rootBackground(page: Page): Promise<string> {
  return page.evaluate(
    () => getComputedStyle(document.documentElement).backgroundColor,
  );
}

/**
 * Assert the applied theme on the root element (document.documentElement)
 * by its exact canvas background. Polled because Gambol transitions colours
 * when the theme changes.
 *
 * @param page - the page under test
 * @param canvas - the expected computed background colour
 */
async function expectAppliedTheme(page: Page, canvas: string): Promise<void> {
  await expect.poll(() => rootBackground(page)).toBe(canvas);
}

test.describe("system-following theming (US1)", () => {
  test.describe("light color scheme → light theme", () => {
    test("applies the light theme on the home screen", async ({ page }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto("/");
      await expectAppliedTheme(page, LIGHT_CANVAS);
    });

    test("applies the light theme on the signed-in files screen", async ({
      page,
      context,
    }) => {
      await context.addCookies([SESSION_COOKIE]);
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto("/files");
      await expect(page.getByText("archive.zip")).toBeVisible();
      await expectAppliedTheme(page, LIGHT_CANVAS);
    });
  });

  test.describe("dark color scheme → dark theme", () => {
    test("applies the dark theme on the home screen", async ({ page }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto("/");
      await expectAppliedTheme(page, DARK_CANVAS);
    });

    test("applies the dark theme on the signed-in files screen", async ({
      page,
      context,
    }) => {
      await context.addCookies([SESSION_COOKIE]);
      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto("/files");
      await expect(page.getByText("archive.zip")).toBeVisible();
      await expectAppliedTheme(page, DARK_CANVAS);
    });
  });

  test.describe("live preference flip (SC-002)", () => {
    test("switches light → dark → light on /files with no reload and no lost state", async ({
      page,
      context,
    }) => {
      await context.addCookies([SESSION_COOKIE]);
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto("/files");
      await expect(page.getByText("archive.zip")).toBeVisible();
      await expectAppliedTheme(page, LIGHT_CANVAS);

      // Marker proving the page is never reloaded or navigated: a reload
      // would wipe this window property.
      await page.evaluate(() => {
        window.__themeSpecMarker = "alive";
      });

      // Flip light → dark: the CSS media query re-evaluates live.
      await page.emulateMedia({ colorScheme: "dark" });
      await expectAppliedTheme(page, DARK_CANVAS);
      expect(page.url()).toContain("/files");
      await expect(page.getByText("archive.zip")).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => window.__themeSpecMarker))
        .toBe("alive");

      // Flip dark → light: back to the light theme, state still intact.
      await page.emulateMedia({ colorScheme: "light" });
      await expectAppliedTheme(page, LIGHT_CANVAS);
      await expect(page.getByText("archive.zip")).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => window.__themeSpecMarker))
        .toBe("alive");
    });
  });

  test.describe("no system preference (edge case)", () => {
    test("falls back to the light theme; dark never appears spuriously", async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: "no-preference" });
      await page.goto("/");
      await expectAppliedTheme(page, LIGHT_CANVAS);
    });
  });

  test.describe("mobile width in dark theme (SC-004)", () => {
    test("the file browser has no horizontal overflow at 375px in dark mode", async ({
      page,
      context,
    }) => {
      await context.addCookies([SESSION_COOKIE]);
      await page.emulateMedia({ colorScheme: "dark" });
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto("/files");
      // The listing rendered inside the dark theme: no horizontal
      // scroll at the narrowest supported width (the light-mode sweep
      // lives in browse.spec).
      await expect(page.getByText("archive.zip")).toBeVisible();
      await expectAppliedTheme(page, DARK_CANVAS);
      await expectNoHorizontalOverflow(page);
    });

    test("the admin screen has no horizontal overflow at 375px in dark mode", async ({
      page,
      context,
    }) => {
      // The pre-seeded admin session (same pattern as e2e/admin.spec.ts).
      await context.addCookies([
        {
          name: "jivedrive_session",
          value: "admin-session",
          url: "http://localhost:5173",
        },
      ]);
      await page.emulateMedia({ colorScheme: "dark" });
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto("/admin");
      // The user management screen rendered inside the dark theme: no
      // horizontal scroll at the narrowest supported width (the light-mode
      // sweep lives in admin.spec).
      await expect(
        page.getByRole("heading", { name: "User management" }),
      ).toBeVisible();
      await expectAppliedTheme(page, DARK_CANVAS);
      await expectNoHorizontalOverflow(page);
    });
  });
});
