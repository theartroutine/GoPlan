import { expect, test, type Locator, type Page } from "@playwright/test";

test("personal trip actions open authorized panels and clear after a vote or task", async ({ page, browser }, info) => {
  const phone = info.project.use.hasTouch;
  const activate = (target: Locator) => phone ? target.tap() : target.press("Enter");
  const ip = phone ? 113 : 111;
  const actions = (viewer: Page) => viewer.getByRole("region", { name: "Your pending actions" });
  async function visit(viewer: Page, role: "lead" | "member") {
    if (phone) await viewer.setViewportSize({ width: 375, height: 667 });
    await viewer.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${role === "member" ? ip : ip + 1}` });
    await viewer.goto("/login");
    await viewer.getByLabel("Email", { exact: true }).fill(`pending-${role}-${info.project.name}@example.test`);
    await viewer.getByLabel("Password", { exact: true }).fill("testpass123!");
    await activate(viewer.getByRole("button", { name: "Sign in", exact: true }));
    const heading = viewer.getByRole("heading", { name: "Pier weekend", exact: true });
    await activate(viewer.getByRole("link").filter({ has: heading }));
  }

  await page.route("**/attention", (route) => route.fulfill({ status: 503, json: {} }));
  await visit(page, "member");
  await expect(page.getByRole("button", { name: "Retry actions" })).toBeVisible();
  await page.unroute("**/attention");
  const success = page.waitForResponse((res) => res.url().endsWith("/attention") && res.ok());
  await activate(page.getByRole("button", { name: "Retry actions" }));
  const response = await success;
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(await response.json()).toEqual({
    role: "MEMBER", status: "PLANNING", unvoted_polls: 1, assigned_tasks: 1, review_proposals: null,
  });
  const nav = page.getByRole("navigation", { name: "Trip", exact: true });
  await expect(nav.getByRole("link")).toHaveCount(7);
  await expect(nav.getByRole("button", { name: "Leave Trip" })).toBeInViewport({ ratio: 1 });
  expect(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight <= 96)).toBe(true);
  await expect(actions(page).getByRole("link")).toHaveCount(2);
  await activate(actions(page).getByRole("link", { name: /awaiting your vote/ }));
  await expect(page.getByRole("article").filter({ hasText: "Breakfast?" })).toBeFocused();
  await expect(page.getByRole("button", { name: /^Cafe/ })).toBeInViewport({ ratio: 1 });
  await activate(page.getByRole("button", { name: /^Cafe/ }));
  await expect(page.getByText("Your vote", { exact: true })).toBeVisible();
  await page.goBack();
  await expect(actions(page).getByRole("link")).toHaveCount(1);
  await activate(actions(page).getByRole("link", { name: /assigned to you/ }));
  await expect(page.getByRole("button", { name: "Mine", exact: true })).toBeFocused();
  await expect(page.getByText("Buy snacks")).toHaveCount(0);
  const task = page.getByRole("checkbox", { name: "Pack raincoats" });
  if (phone) await task.tap();
  else await task.press("Space");
  await expect(task).toBeChecked();
  await page.goBack();
  await expect(actions(page)).toHaveCount(0);

  const lead = await browser.newPage();
  await visit(lead, "lead");
  await activate(actions(lead).getByRole("link", { name: /proposals to review/ }));
  const panel = lead.getByRole("region", { name: "Expense proposals" });
  await expect(panel).toBeFocused();
  await expect(panel.getByRole("button", { name: /Ferry/ })).toBeInViewport();
  await lead.close();
});
