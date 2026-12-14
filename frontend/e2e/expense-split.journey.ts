import { expect, test, type Locator, type Page } from "@playwright/test";

import { openTripSection } from "./responsive";

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Space");
}

async function openExpenses(page: Page, traveler: number, name = "Taxi weekend") {
  // Each traveler keeps a separate refresh budget on the shared loopback stack.
  const device = test.info().project.use.hasTouch ? 40 : 30;
  await page.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${device + traveler}` });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`taxi${traveler}-${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(page.getByRole("button", { name: "Sign in", exact: true }));
  const heading = page.getByRole("heading", { name, exact: true });
  await page.getByRole("link").filter({ has: heading }).click();
  await page.getByRole("link", { name: "Expenses", exact: true }).click();
}

test("a captain splits a taxi among three riders and a member sees their shares", async ({ page, browser }) => {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const checkbox = (name: RegExp) => page.getByRole("checkbox", { name });
  await openExpenses(page, 0);
  await activate(button("Add expense").first());
  const name = page.getByLabel("Expense name");
  const longName = "ế".repeat(119) + "🚕x";
  await name.fill(longName);
  await expect(name).toHaveValue(longName);
  await page.getByLabel("Total amount").fill("100000");
  await activate(button("Create expense"));
  await expect(page.getByRole("alert")).toContainText("120 characters");
  await name.fill("Taxi");
  await expect(page.getByText("6 of 6 selected")).toBeVisible();
  await activate(button("Clear all"));
  await expect(button("Create expense")).toBeDisabled();
  await activate(button("Select all"));
  await expect(checkbox(/Jo Park/)).toBeChecked();
  await activate(button("Clear all"));
  for (const name of [/Sam Bay/, /An Hill/, /Mai Lake/]) await activate(checkbox(name));
  await expect(page.getByRole("alert")).toContainText("Include the collector");
  await expect(button("Create expense")).toBeDisabled();
  const collector = page.getByLabel("Collector", { exact: true });
  await collector.selectOption({ label: await collector.getByRole("option", { name: /An Hill/ }).innerText() });
  await expect(page.getByText("3 of 6 selected")).toBeVisible();
  await expect(checkbox(/Mai Lake/)).toHaveAccessibleName(/33[.,]334/);
  await expect(checkbox(/An Hill/)).toHaveAccessibleName(/33[.,]333/);
  const dialog = page.getByRole("dialog", { name: "Add expense" });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await expect(button("Create expense")).toBeEnabled();
  await expect(button("Create expense")).toBeInViewport({ ratio: 1 });

  const release = Promise.withResolvers<void>();
  await page.route("**/expenses", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await release.promise;
    await route.fulfill({ status: 503, json: { detail: "Please retry the save." } });
  });
  await activate(button("Create expense"));
  await expect(checkbox(/Mai Lake/)).toBeDisabled();
  await expect(button("Create expense")).toBeDisabled();
  release.resolve();
  await expect(dialog.getByRole("alert")).toHaveText("Please retry the save.");
  await expect(checkbox(/Mai Lake/)).toBeChecked();
  await page.unroute("**/expenses");
  await activate(button("Create expense"));
  await activate(button("Open Taxi"));
  const details = page.getByRole("complementary", { name: "Expense details" });
  await expect(details).toContainText("Participants (3)");
  await expect(details.getByText("Share", { exact: true }).locator("..").filter({ hasText: /33[.,]334/ })).toHaveCount(1);
  await expect(details.getByText("Share", { exact: true }).locator("..").filter({ hasText: /33[.,]333/ })).toHaveCount(2);
  await expect(details).not.toContainText("Kai West");

  const member = await browser.newPage();
  await openExpenses(member, 1);
  await expect(member.getByRole("button", { name: "Add expense", exact: true })).toHaveCount(0);
  await activate(member.getByRole("button", { name: "Open Taxi" }));
  await expect(member.getByText(/Participants \(3\)/)).toBeVisible();
  await expect(member.getByRole("button", { name: "Edit expense" })).toHaveCount(0);

  await activate(button("Edit expense"));
  await expect(checkbox(/Kai West/)).not.toBeChecked();
  await activate(checkbox(/Sam Bay/));
  await activate(button("Save expense"));
  await expect(page.getByRole("dialog", { name: "Edit expense" })).toHaveCount(0);
  await expect(member.getByText(/Participants \(2\)/)).toBeVisible();
  await page.reload();
  await activate(button("Open Taxi"));
  await expect(details).toContainText("Participants (2)");
  await expect(details).not.toContainText("Sam Bay");
  await expect(details.getByText("Share", { exact: true }).locator("..").filter({ hasText: /50[.,]000/ })).toHaveCount(2);

  await activate(button("Close expense details"));
  await openTripSection(page, "Members");
  await activate(button("Remove Mai Lake"));
  await activate(button("Remove"));
  await expect(member.getByText(/Trip access lost|Trip not found/)).toBeVisible();
  await expect(member.getByText(/Participants \(2\)/)).toHaveCount(0);
  await member.close();
});

test("custom shares survive editing, payment and settlement across accounts", async ({ page, browser }) => {
  const member = await browser.newPage();
  const button = (name: string, viewer = page) => viewer.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await openExpenses(page, 4, "Museum weekend");
  await openExpenses(member, 5, "Museum weekend");
  await activate(button("Add expense").first());
  await page.getByLabel("Expense name").fill("Tickets");
  await page.getByLabel("Total amount").fill("10.01");
  await page.getByText("Percentages", { exact: true }).click();
  await page.getByLabel(/Percentage for Kim Lee/).fill("25");
  await page.getByLabel(/Percentage for Jo Park/).fill("74.99");
  await expect(dialog).toContainText("0.01% left to assign");
  await expect(button("Create expense")).toBeDisabled();
  await page.getByLabel(/Percentage for Jo Park/).fill("75");
  await expect(dialog).toContainText("$2.50");
  await expect(dialog).toContainText("$7.51");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await activate(button("Create expense"));
  await activate(button("Open Tickets", member));
  await expect(member.getByRole("complementary", { name: "Expense details" })).toContainText(/Percentage split.*25%.*\$2.50.*75%.*\$7.51/);
  await activate(button("Open Tickets"));
  await activate(button("Edit contribution for Kim Lee"));
  await page.getByLabel("Amount Kim Lee contributed").fill("10.01");
  await activate(button("Save contribution for Kim Lee"));
  await expect(page.getByRole("complementary", { name: "Expense details" })).toContainText("+$7.51");
  await page.reload();
  await activate(button("Open Tickets"));
  await activate(button("Edit expense"));
  await expect(page.getByRole("radio", { name: "Percentages" })).toBeChecked();
  await expect(page.getByLabel(/Percentage for Jo Park/)).toHaveValue("75");
  await page.getByRole("radio", { name: "Percentages" }).press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Amounts" })).toBeChecked();
  await page.getByLabel(/Amount for Kim Lee/).fill("1.02");
  await page.getByLabel(/Amount for Jo Park/).fill("9.00");
  await expect(page.getByText("Over by $0.01.")).toBeVisible();
  await expect(button("Save expense")).toBeDisabled();
  await page.getByLabel(/Amount for Jo Park/).fill("8.99");
  await activate(button("Save expense"));
  await expect(member.getByRole("complementary", { name: "Expense details" })).toContainText(/Exact amounts.*\$1.02.*\$10.01.*\$8.99/);
  await activate(button("Close expense details", member));
  // On a phone the details sheet is modal, so the captain closes it before reaching the page.
  await activate(button("Close expense details"));
  await activate(button("Finalize settlement"));
  await activate(button("Finalize"));
  await expect(member.getByRole("region", { name: "Settlement transfer list" })).toContainText("$8.99");
  await activate(button("I sent it", member));
  await activate(button("Confirm", member));
  await activate(button("I received it"));
  await activate(button("Confirm"));
  await expect(member.getByText("Received", { exact: true })).toBeVisible();
  await member.close();
});
