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

test("connects an automation to another device", async ({ page }) => {
  const id = Date.now().toString(36);
  const install = async (example: string, slug: string) => {
    await page.goto(`/gallery/${example}`);
    await page.getByRole("button", { name: "Install" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Device Slug").fill(slug);
    return dialog;
  };
  const light = `light-switch-${id}`;
  await (await install("light-switch", light)).getByRole("button", { name: "Install" }).click();
  await expect(page).toHaveURL(new RegExp(`/devices/${light}$`));

  const dialog = await install("wireless-switch", `wall-${id}`);
  await dialog.getByRole("combobox", { name: "The board with the lamp" }).click();
  await page.getByRole("option", { name: "Light switch" }).last().click();
  await dialog.getByRole("button", { name: "Install" }).click();
  await expect(page).toHaveURL(new RegExp(`/devices/wall-${id}$`));
  await page.goto(`${page.url()}/script`);
  await expect(page.getByLabel("Device script")).toContainText(`const LIGHT_DEVICE = "light-switch`);
});
