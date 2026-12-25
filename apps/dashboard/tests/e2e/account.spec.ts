import { expect, test } from "./fixtures";

test.describe("Account page", () => {
  test("displays profile information", async ({ page }) => {
    await page.goto("/account");

    await expect(
      page.getByRole("heading", { name: "Settings" }),
    ).toBeVisible({ timeout: 10000 });

    // Profile section shows user details
    await expect(
      page.getByRole("heading", { name: "Alice Johnson" }),
    ).toBeVisible();
    await expect(page.getByText("alice@example.com").first()).toBeVisible();
  });

  test("shows email verification status", async ({ page }) => {
    await page.goto("/account");
    await expect(page.getByText("Verified", { exact: true })).toBeVisible();
  });

  test("shows member since date", async ({ page }) => {
    await page.goto("/account");
    await expect(page.getByText("Member since")).toBeVisible();
  });

  test("keeps the chosen theme after a reload", async ({ page }) => {
    await page.goto("/account");
    await page.getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("body")).toHaveClass(/body--dark/);
    await page.reload();
    await expect(page.locator("body")).toHaveClass(/body--dark/);
    await page.getByRole("radio", { name: "Light" }).click();
    await expect(page.locator("body")).toHaveClass(/body--light/);
  });

  test("shows the state of the server backup", async ({ page }) => {
    await page.goto("/account");
    await expect(
      page.getByRole("heading", { name: "Server backup" }),
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByText("Last backup")).toBeVisible();
  });

  test("delete account dialog requires typing DELETE", async ({ page }) => {
    await page.goto("/account");
    await expect(page.getByRole("button", { name: "Delete Account" })).toBeVisible({ timeout: 10000 });

    // Click Delete Account button
    await page
      .getByRole("button", { name: "Delete Account" })
      .first()
      .click();

    // Dialog appears
    await expect(
      page.locator(".q-dialog").getByText("Delete Account").first(),
    ).toBeVisible();
    await expect(
      page.getByText("Are you sure you want to delete your account?"),
    ).toBeVisible();

    // Delete button is disabled initially
    const deleteBtn = page
      .locator(".q-dialog")
      .getByRole("button", { name: "Delete Account" });
    await expect(deleteBtn).toBeDisabled();

    // Type DELETE + the account password to enable
    await page.getByPlaceholder("DELETE").fill("DELETE");
    await expect(deleteBtn).toBeDisabled();
    await page.getByPlaceholder("Enter your password").fill("password123");
    await expect(deleteBtn).toBeEnabled();

    // Submit with a wrong password: the server re-verifies the password
    // (argon2id) and rejects with 401 - asserting the request actually
    // round-trips. A real deletion is intentionally NOT submitted here: the
    // seeded user is shared by every spec file in the run.
    await page.getByPlaceholder("Enter your password").fill("wrong-password");
    await deleteBtn.click();
    await expect(page.getByText("Password is incorrect.")).toBeVisible({
      timeout: 10000,
    });
    // Account survives: the dialog is still open.
    await expect(page.getByPlaceholder("DELETE")).toBeVisible();

    // Close dialog
    await page.keyboard.press("Escape");
  });
});
