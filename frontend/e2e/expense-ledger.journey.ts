import { expect, test, type Locator, type Page } from "@playwright/test";

const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

test("a long ledger shows the newest page, loads older expenses on request and searches the whole trip", async ({ page }) => {
  const { name, use } = test.info().project;
  await page.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${use.hasTouch ? 243 : 244}` });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`ledger-guest-${name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  const heading = page.getByRole("heading", { name: "Long ledger", exact: true });
  await activate(page.getByRole("link").filter({ has: heading }));
  await activate(page.getByRole("link", { name: "Expenses", exact: true }));

  const list = page.getByRole("region", { name: "Expense list" });
  const rows = list.getByRole("button", { name: /^Open Receipt / });
  // Trip totals cover all 60 expenses even though one page holds 50 rows.
  await expect(page.getByText("60 expenses", { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toHaveAccessibleName("Open Receipt 60");
  await expect(list.getByText("Showing 50 of 60")).toBeVisible();
  await expect(page.getByText("$240.00").first()).toBeVisible();

  const more = button(list, "Show more expenses");
  await activate(more);
  await expect(rows).toHaveCount(60);
  await expect(rows.last()).toHaveAccessibleName("Open Receipt 01");
  await expect(more).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Search runs in Django, so it finds rows that were never on the first page.
  await page.reload();
  await expect(rows).toHaveCount(50);
  await page.getByLabel("Search expenses").fill("Receipt 03");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAccessibleName("Open Receipt 03");
  await expect(page).toHaveURL(/q=Receipt\+03/);

  await activate(rows.first());
  const details = page.getByRole("complementary", { name: "Expense details" });
  await expect(details.getByRole("heading", { name: "Details for Receipt 03" })).toBeVisible();
  await activate(button(page, "Close expense details"));
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/q=Receipt\+03/);
});
