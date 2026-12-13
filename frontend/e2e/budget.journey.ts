import { expect, test, type Locator, type Page } from "@playwright/test";

import { openTripSection, tripNav } from "./responsive";

const card = (page: Page) => page.getByRole("region", { name: "Trip budget" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function openOverview(page: Page, role: "lead" | "member") {
  const { name, use } = test.info().project;
  const address = (use.hasTouch ? 101 : 103) + Number(role === "member");
  await page.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${address}` });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`budget-${role}-${name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  const heading = page.getByRole("heading", { name: "City break", exact: true });
  await activate(page.getByRole("link").filter({ has: heading }));
  await card(page).scrollIntoViewIfNeeded();
}

async function setBudget(page: Page, amount: string) {
  await activate(card(page).getByRole("link", { name: /Set a budget|Edit budget/ }));
  await page.getByLabel("Budget estimate").fill(amount);
  await activate(button(page, "Save changes"));
  await expect(card(page).getByRole("link", { name: "Edit budget" })).toBeVisible();
}

test("Overview compares current spending across accounts and retires stale totals on failure", async ({ page, browser }) => {
  const member = await browser.newPage();
  await openOverview(page, "lead");
  const secondTab = await page.context().newPage();
  await secondTab.goto(page.url());
  await expect(card(secondTab)).toContainText("Not set yet");
  await openOverview(member, "member");
  const budget = card(member);
  await expect(budget).toContainText("Not set yet");
  await expect(budget).toContainText("No expenses yet.");
  await expect(budget.getByRole("link", { name: /budget/i })).toHaveCount(0);
  await setBudget(page, "10.01");
  await expect(budget).toContainText(/Remaining\s*\$10.01/);
  await expect(card(secondTab)).toContainText(/Remaining\s*\$10.01/);
  await activate(card(secondTab).getByRole("link", { name: "Edit budget" }));
  await expect(secondTab.getByLabel("Budget estimate")).toHaveValue("10.01");
  await secondTab.close();

  await expect(card(page).getByRole("link", { name: "Review expenses" })).toHaveCount(0);
  await activate(tripNav(page).getByRole("link", { name: "Expenses", exact: true }));
  await activate(button(page, "Add expense").first());
  await page.getByLabel("Expense name").fill("Entrance");
  await page.getByLabel("Total amount").fill("8");
  await activate(button(page, "Create expense"));
  await expect(budget).toContainText(/Spent\s*\$8.00.*Remaining\s*\$2.01/);
  expect(await budget.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await activate(page.getByRole("link", { name: "Overview", exact: true }));
  await setBudget(page, "8");
  await expect(budget).toContainText(/At budget\s*\$0.00/);
  await setBudget(page, "0");
  await expect(budget).toContainText(/Over budget\s*\$8.00/);
  await expect(budget.getByRole("link", { name: "Edit budget" })).toHaveCount(0);

  const release = Promise.withResolvers<void>();
  await member.route("**/api/trips/*/expenses", async (route) => {
    await release.promise;
    await route.fulfill({ status: 503, json: { detail: "Retry" } });
  }, { times: 1 });
  await member.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(budget).toContainText("Checking spending");
  await expect(budget).not.toContainText("$8.00");
  release.resolve();
  await expect(budget).toContainText("Couldn’t load spending.");
  await expect(budget).not.toContainText("$8.00");
  // A manual retry can itself be rate-limited. Wait for a single authorized
  // GET even if the tab comes back into view during the cooldown.
  const spendPath = "**/api/trips/*/expenses";
  const attempts: number[] = [];
  await member.route(spendPath, async (route) => {
    attempts.push(Date.now());
    if (attempts.length === 1) {
      await route.fulfill({ status: 429, headers: { "Retry-After": "2" }, json: {} });
    } else {
      await route.continue();
    }
  });
  await activate(button(member, "Retry spending"));
  await expect(budget).toContainText("Spending will refresh automatically.");
  await expect(budget).not.toContainText("$8.00");
  await expect(button(member, "Retry spending")).toHaveCount(0);
  await member.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(budget).toContainText(/Over budget\s*\$8.00/);
  expect(attempts).toHaveLength(2);
  expect(attempts[1] - attempts[0]).toBeGreaterThanOrEqual(2000);
  await member.unroute(spendPath);

  await openTripSection(page, "Members");
  await activate(button(page, "Remove Sam West"));
  const removed = page.waitForResponse((result) => result.request().method() === "DELETE"
    && new URL(result.url()).pathname.includes("/members/"));
  await activate(button(page, "Remove"));
  expect((await removed).status()).toBe(200);
  await expect(member.getByText(/Trip access lost|Trip not found/)).toBeVisible();
  await expect(budget).toHaveCount(0);
  await member.close();
});
