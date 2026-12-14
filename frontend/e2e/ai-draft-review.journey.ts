import { expect, test, type Locator, type Page } from "@playwright/test";

import { openTripSection } from "./responsive";

const button = (scope: Locator | Page, name: string) => scope.getByRole("button", { name, exact: true });
const activate = (target: Locator) => test.info().project.use.hasTouch ? target.tap() : target.press("Enter");

async function enterChat(viewer: Page, role: "lead" | "rider", scenario: "" | "stale-" | "cancel-" = "") {
  const device = scenario + test.info().project.name;
  const base = test.info().project.use.hasTouch ? 103 : 101;
  const address = { "": base, "stale-": base + 4, "cancel-": 109 }[scenario] + Number(role === "rider");
  await viewer.setExtraHTTPHeaders({ "X-Real-IP": "192.0.2." + address });
  await viewer.goto("/login");
  await viewer.getByLabel("Email", { exact: true }).fill(`review-${role}-${device}@example.test`);
  await viewer.getByLabel("Password", { exact: true }).fill("testpass123!");
  await viewer.getByRole("button", { name: "Sign in", exact: true }).click();
  await viewer.getByRole("link").filter({ has: viewer.getByRole("heading", { name: "Draft review trip", exact: true }) }).click();
  await viewer.getByRole("link", { name: "Chat", exact: true }).click();
  await expect(viewer.getByRole("textbox", { name: "Message" })).toBeVisible();
}

test("draft review keeps edits separate from execution and respects each viewer", async ({ page, browser }, info) => {
  const phone = info.project.use.hasTouch;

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
  await expect(fare).toContainText("Equal split (2)");
  await expect(fare).toContainText(/Kim Lake.*25,000 VND\s*Linh Hill.*25,000 VND/);
  await expect(member.getByRole("group", { name: "Add expense" })).not.toContainText("25,000 VND");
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
  const cancel = button(fare, "Cancel");
  // Saving replaces the editor with a shorter preview in a virtualized row.
  // Check the actual touch target after the scroll position is reconciled.
  await cancel.scrollIntoViewIfNeeded();
  await expect(cancel).toBeInViewport({ ratio: 1 });
  const [cancelled] = await Promise.all([
    page.waitForResponse((result) =>
      result.request().method() === "POST" && result.url().endsWith("/cancel"), { timeout: 10_000 }),
    activate(cancel),
  ]);
  expect(cancelled.ok()).toBe(true);
  await expect(fare).toContainText("Cancelled");
  await expect(visit).toContainText("Draft ready");
  await activate(button(visit, "Confirm"));
  await expect(visit).toContainText("Changes applied.");
  await expect(other).toContainText("Changes applied.");
  await page.reload();
  await expect(visit).toContainText("Changes applied.");
  await expect(button(visit, "Confirm")).toHaveCount(0);
  await expect(fare).toContainText("Cancelled");
  await member.close();
});

test("stale AI splits require a new draft after the group changes", async ({ page }) => {
  await enterChat(page, "lead", "stale-");
  const fare = page.getByRole("group", { name: "Add expense" });
  async function requestTaxi() {
    await page.getByRole("textbox", { name: "Message" }).fill("@GoPlanAI review another museum visit");
    await activate(page.getByRole("button", { name: "Send message" }));
    const taxi = fare.last();
    await taxi.getByRole("textbox", { name: "Title" }).fill("Museum taxi");
    await activate(button(taxi, "Save info"));
    await expect(button(taxi, "Confirm")).toBeEnabled();
    return taxi;
  }

  const old = await requestTaxi();
  await expect(old).toContainText(/Kim Lake.*25,000 VND\s*Linh Hill.*25,000 VND/);
  const group = await page.context().newPage();
  await group.goto(page.url());
  await openTripSection(group, "Members");
  await activate(button(group, "Remove Linh Hill"));
  await activate(button(group, "Remove"));
  await expect(button(group, "Remove Linh Hill")).toHaveCount(0);
  await group.getByRole("link", { name: "Expenses", exact: true }).click();
  await expect(button(group, "Add expense").first()).toBeVisible();
  const conflict = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/confirm"));
  await activate(button(old, "Confirm"));
  expect((await conflict).status()).toBe(409);
  await expect(old).toContainText("Check who is on the trip and ask GoPlanAI for a new expense draft.");
  await expect(button(old, "Confirm")).toHaveCount(0);
  await expect(button(group, "Open Museum taxi")).toHaveCount(0);

  const fresh = await requestTaxi();
  await expect(fresh).toContainText("Equal split (1)");
  await expect(fresh).toContainText(/Kim Lake.*50,000 VND/);
  await expect(fresh).not.toContainText("Linh Hill");
  await activate(button(fresh, "Confirm"));
  await expect(fresh).toContainText("Changes applied.");
  await activate(button(group, "Open Museum taxi"));
  // The panel must be open (not just kept in the DOM) before its contents count.
  const details = group.getByRole("complementary", { name: "Expense details" });
  await expect(details).toBeVisible();
  await expect(details).toContainText("Participants (1)");
  await group.close();
});

test("touch cancellation stays on the saved draft after the editor shrinks", async ({ page }, info) => {
  test.skip(!info.project.use.hasTouch, "Touch interaction");
  await enterChat(page, "lead", "cancel-");
  const fares = page.getByRole("group", { name: "Add expense" });
  for (const title of ["Museum taxi", "Station taxi", "Hotel taxi"]) {
    await page.getByRole("textbox", { name: "Message" }).fill(`@GoPlanAI review ${title}`);
    await page.getByRole("button", { name: "Send message" }).tap();
    const editor = fares.last();
    await editor.getByRole("textbox", { name: "Title" }).fill(title);
    await editor.getByRole("button", { name: "Save info" }).tap();
    const draft = fares.filter({ hasText: title });
    await expect(draft).toContainText("Draft ready");
    const cancel = draft.getByRole("button", { name: "Cancel", exact: true });
    await cancel.scrollIntoViewIfNeeded();
    await expect(cancel).toBeInViewport({ ratio: 1 });
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/cancel")),
      cancel.tap(),
    ]);
    expect(response.ok()).toBe(true);
    await expect(draft).toContainText("Draft cancelled. No changes applied.");
    await expect(draft.getByRole("button", { name: "Confirm" })).toHaveCount(0);
  }
  await page.reload();
  await expect(fares.filter({ hasText: "Cancelled" })).toHaveCount(3);
});
