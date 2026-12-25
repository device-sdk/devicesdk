import { expect, test } from "./fixtures";

test.describe("Navigation", () => {
  test("sidebar shows navigation links", async ({ page }) => {
    await page.goto("/projects");

    const drawer = page.locator(".q-drawer");
    await expect(drawer.getByText("Projects", { exact: true })).toBeVisible();
    await expect(drawer.getByText("API Tokens", { exact: true })).toBeVisible();
    await expect(drawer.getByText("Settings", { exact: true })).toBeVisible();
  });

  test("can navigate between pages via sidebar", async ({ page }) => {
    await page.goto("/projects");

    const drawer = page.locator(".q-drawer");

    // Navigate to Tokens
    await drawer.getByText("API Tokens", { exact: true }).click();
    await expect(page).toHaveURL(/\/tokens/);
    await expect(
      page.getByText("Manage API tokens for programmatic access"),
    ).toBeVisible();

    // Navigate to Settings
    await drawer.getByText("Settings", { exact: true }).click();
    await expect(page).toHaveURL(/\/account/);

    // Navigate back to Projects
    await drawer.getByText("Projects", { exact: true }).click();
    await expect(page).toHaveURL(/\/projects/);
  });

  test("unauthenticated users are redirected to login", async ({
    browser,
  }) => {
    // Explicitly pass empty storageState to override the project default
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const page = await context.newPage();

    await page.goto("http://localhost:9000/projects");

    // Should redirect to login (may take a moment for the SPA router guard)
    await expect(page).toHaveURL(/\/login/, { timeout: 15000 });
    await expect(page.getByText("Sign in to DeviceSDK")).toBeVisible();

    await context.close();
  });

  test("login page shows the local email/password form", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const page = await context.newPage();

    await page.goto("http://localhost:9000/login");

    // Local auth replaced Google OAuth: email + password fields and a
    // "Sign in" button, under the DeviceSDK brand.
    await expect(page.getByText("Sign in to DeviceSDK")).toBeVisible();
    await expect(page.locator('input[type="email"]')).toBeVisible();
    await expect(page.locator('input[type="password"]')).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(page.getByText("DeviceSDK").first()).toBeVisible();

    await context.close();
  });

  test("root URL redirects to projects", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/projects/);
  });
});
