/**
 * Custom test fixtures for E2E tests.
 * All spec files import from here so fixtures can be extended in one place.
 */
import type { Page } from "@playwright/test";

export { test, expect } from "@playwright/test";

/** Opens a section of the project or device in view through the side menu. */
export async function openSection(page: Page, name: string) {
  await page
    .locator(".q-drawer")
    .getByRole("link", { name, exact: true })
    .click();
}
