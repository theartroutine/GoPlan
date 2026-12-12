import { expect, test, type Locator, type Page } from "@playwright/test";

test("draft review keeps edits separate from execution and respects each viewer", async ({ page, browser }, info) => {
  const phone = info.project.use.hasTouch;
  const activate = (target: Locator) => phone ? target.tap() : target.press("Enter");
  const button = (scope: Locator, name: string) => scope.getByRole("button", { name, exact: true });

  async function enterChat(viewer: Page, role: "lead" | "rider") {
    const address = (phone ? 103 : 101) + (role === "rider" ? 1 : 0);
    await viewer.setExtraHTTPHeaders({ "X-Real-IP": "192.0.2." + address });
    await viewer.goto("/login");
    await viewer.getByLabel("Email", { exact: true }).fill(`review-${role}-${info.project.name}@example.test`);
    await viewer.getByLabel("Password", { exact: true }).fill("testpass123!");
    await viewer.getByRole("button", { name: "Sign in", exact: true }).click();
    await viewer.getByRole("link").filter({ has: viewer.getByRole("heading", { name: "Draft review trip", exact: true }) }).click();
    await viewer.getByRole("link", { name: "Chat", exact: true }).click();
    await expect(viewer.getByRole("textbox", { name: "Message" })).toBeVisible();
  }

  const member = await browser.newPage();
  await enterChat(member, "rider");
  await enterChat(page, "lead");
  await page.getByRole("textbox", { name: "Message" }).fill("@GoPlanAI review the museum visit");
  await activate(page.getByRole("button", { name: "Send message" }));

  const visit = page.getByRole("group", { name: "Add activity" });
  const fare = page.getByRole("group", { name: "Add expense" });
  const other = member.getByRole("group", { name: "Add activity" });
  await expect(other).toContainText("Waiting for details");
  await expect(other.getByRole("textbox")).toHaveCount(0);
  await expect(visit).toContainText("Asia/Ho_Chi_Minh");
  await visit.getByLabel("Start", { exact: true }).fill("10:00");
  await visit.getByLabel("End", { exact: true }).fill("09:00");
  await expect(visit.getByRole("alert")).toHaveText(/after start time/);
  await expect(button(visit, "Save info")).toBeDisabled();
  await visit.getByLabel("End", { exact: true }).fill("11:00");
  await expect(visit).toContainText("Unsaved changes");
  await expect(button(visit, "Confirm")).toHaveCount(0);
  await expect(fare).toContainText("Needs info");
  await expect(page.getByText(/Please enter an expense name of 1 to 120 characters/)).toBeVisible();
  const history = page.getByRole("region", { name: "Chat history" });
  await history.press("Home");
  await expect(history.getByRole("listitem").first()).toHaveAttribute("aria-setsize", "52");
  await history.press("Home");
  await expect(history.getByText("Route stop 1", { exact: true })).toBeInViewport();
  await expect(visit.getByLabel("Start", { exact: true })).toHaveValue("10:00");
  await history.press("End");
  await expect(visit.getByLabel("End", { exact: true })).toHaveValue("11:00");
  await activate(button(visit, "Save info"));
  await expect(visit).toContainText("Draft saved");
  await expect(visit).toContainText("10:00 – 11:00");
  await expect(other).toContainText("Only the trip captain");
  await expect(button(other, "Confirm")).toHaveCount(0);
  expect(await visit.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
  if (!phone) await expect(visit.getByRole("status").locator("..")).toBeFocused();

  const title = fare.getByRole("textbox", { name: "Title" });
  const name = "ế".repeat(119) + "🚕";
  await title.fill(name + "x");
  await expect(fare.getByRole("alert")).toContainText("120 characters");
  await expect(button(fare, "Save info")).toBeDisabled();
  await title.fill(" " + name + " ");
  await activate(button(fare, "Save info"));
  await expect(fare).toContainText("Draft saved");
  await expect(fare).toContainText(name);
  await expect(button(fare, "Confirm")).toBeEnabled();
  expect(await fare.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await activate(button(fare, "Cancel"));
  await expect(fare).toContainText("Cancelled");
  await expect(visit).toContainText("Ready");
  await activate(button(visit, "Confirm"));
  await expect(visit).toContainText("Changes applied.");
  await expect(other).toContainText("Changes applied.");
  await page.reload();
  await expect(visit).toContainText("Changes applied.");
  await expect(button(visit, "Confirm")).toHaveCount(0);
  await expect(fare).toContainText("Cancelled");
  await member.close();
});
