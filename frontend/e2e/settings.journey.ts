import { expect, test, type Locator } from "@playwright/test";

test("browser preferences survive reload and account changes, then reset", async ({ page }, info) => {
  const touch = info.project.use.hasTouch;
  await page.setExtraHTTPHeaders({ "X-Real-IP": touch ? "192.0.2.62" : "192.0.2.61" });
  const activate = (target: Locator) => touch ? target.tap() : target.press("Enter");
  const openMenu = async () => {
    if (touch) await page.getByRole("button", { name: "Open sidebar" }).tap();
  };
  const settings = page.getByRole("link", { name: "Settings" });
  const dark = page.getByRole("checkbox", { name: "Dark mode" });
  const motion = page.getByRole("checkbox", { name: "Reduce motion" });
  const collapse = page.getByRole("checkbox", { name: "Collapse desktop sidebar" });
  async function signIn(account: string) {
    await page.getByLabel("Email", { exact: true }).fill(`${account}-${info.project.name}@example.test`);
    await page.getByLabel("Password", { exact: true }).fill("testpass123!");
    await activate(page.getByRole("button", { name: "Sign in", exact: true }));
    await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
    await openMenu();
    await activate(settings);
    await expect(page.getByRole("dialog", { name: "Navigation Menu" })).toBeHidden();
  }

  await page.goto("/settings");
  await expect(page).toHaveURL(/\/login$/);
  await signIn("taxi0");
  await expect(dark).not.toBeChecked();
  if (touch) await page.getByText("Dark mode", { exact: true }).tap();
  else await dark.press("Space");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(motion).not.toBeChecked();
  if (touch) await motion.tap();
  else await motion.press("Space");
  if (touch) await collapse.tap();
  else await collapse.press("Space");
  await expect(collapse).toBeChecked();
  await expect(page.locator("aside")).toHaveCSS("transition-duration", "0s");
  if (!touch) await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();

  await page.reload();
  await expect(dark).toBeChecked();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(motion).toBeChecked();
  await expect(collapse).toBeChecked();
  await openMenu();
  await expect(settings).toHaveAttribute("aria-current", "page");
  if (touch) {
    await expect(page.getByRole("dialog").getByText("Kai West")).toBeVisible();
    await settings.tap();
    await expect(page.getByRole("button", { name: "Open sidebar" })).toBeFocused();
  }
  await activate(page.getByRole("link", { name: "Change password" }));
  await expect(page).toHaveURL(/\/profile#security$/);
  await expect(page.getByRole("heading", { name: "Security" })).toBeFocused();
  await expect(page.getByLabel("Current password", { exact: true })).toBeInViewport();
  await openMenu();
  await activate(page.getByRole("button", { name: "Log out" }));

  await signIn("taxi3");
  await expect(dark).toBeChecked();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(motion).toBeChecked();
  await expect(collapse).toBeChecked();
  await activate(page.getByRole("button", { name: "Reset to defaults" }));
  await expect(motion).not.toBeChecked();
  await expect(collapse).not.toBeChecked();
  await expect(dark).not.toBeChecked();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.reload();
  await expect(motion).not.toBeChecked();
  await expect(collapse).not.toBeChecked();
  await expect(dark).not.toBeChecked();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});
