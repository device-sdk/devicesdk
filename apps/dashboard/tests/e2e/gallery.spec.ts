import { expect, test } from "./fixtures";

test("installs an automation on a new device", async ({ page }) => {
  await page.goto("/gallery");
  await page.getByLabel("Search automations").fill("garage");
  await page.getByRole("link", { name: "Garage door" }).click();
  await expect(page.getByRole("heading", { name: "Wiring" })).toBeVisible();

  await page.getByRole("combobox", { name: "Board" }).click();
  await page.locator(".q-menu").getByText("ESP32-S3").click();
  await expect(page.getByLabel("Device script")).toContainText("const DOOR_PIN = 5;");

  await page.getByRole("button", { name: "Install" }).click();
  const dialog = page.getByRole("dialog");
  const slug = `garage-${Date.now().toString(36)}`;
  await dialog.getByLabel("Device Slug").fill(slug);
  await dialog.getByRole("button", { name: "Install" }).click();

  await expect(page).toHaveURL(new RegExp(`/devices/${slug}$`));
  await page.goto(`${page.url()}/alerts`);
  await expect(page.getByText("The garage is open")).toBeVisible();
});
