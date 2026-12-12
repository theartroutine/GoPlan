import { expect, test } from "@playwright/test";

test("keyboard navigation skips the shell and returns from overlays", async ({ page }, info) => {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`guest-${info.project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();

  await page.reload();
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await expect(skip).toBeAttached();
  await page.keyboard.press("Tab");
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "+ New trip" })).toBeFocused();

  if (info.project.use.hasTouch) {
    const trigger = page.getByRole("button", { name: "Open sidebar" });
    await trigger.press("Space");
    const drawer = page.getByRole("dialog", { name: "Navigation Menu" });
    await expect(drawer.getByRole("button", { name: "Close sidebar" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(drawer.getByRole("button", { name: "Log out" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  } else {
    await page.getByRole("button", { name: "Collapse sidebar" }).press("Enter");
    const dashboard = page.getByRole("link", { name: "Dashboard" });
    await dashboard.focus();
    await expect(dashboard).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("tooltip", { name: "Dashboard" })).toHaveText("Dashboard");
  }

  const bell = page.getByRole("button", { name: "Notifications", exact: true });
  await bell.press("Enter");
  await expect(page.getByRole("dialog", { name: "Notifications" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bell).toBeFocused();

  const search = page.getByRole("searchbox");
  await search.fill("keyboard");
  await search.press("Enter");
  await expect(page).toHaveURL(/q=keyboard/);
  await expect(search).toBeFocused();
  await page.getByRole("link", { name: "+ New trip" }).press("Enter");
  await page.getByLabel("Trip name").fill("Keyboard trip");
  const timezone = page.getByLabel("Trip timezone");
  await timezone.fill("Asia");
  await timezone.press("ArrowDown");
  await expect(timezone).toHaveAttribute("aria-activedescendant", "timezone-listbox-0");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Currency")).toBeFocused();
  await expect(timezone).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Create trip" }).press("Space");
  const start = page.getByRole("button", { name: "Pick start date" });
  await expect(start).toBeFocused();
  await expect(start).toHaveAccessibleDescription("Please select both start and end dates.");
});
