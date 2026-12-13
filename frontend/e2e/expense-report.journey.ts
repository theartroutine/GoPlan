import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { openTripSection } from "./responsive";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function expenses(page: Page, role: "lead" | "guest") {
  const { name, use } = test.info().project;
  const address = (use.hasTouch ? 111 : 113) + Number(role === "guest");
  await page.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${address}` });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`report-${role}-${name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  const heading = page.getByRole("heading", { name: "Report weekend", exact: true });
  await activate(page.getByRole("link").filter({ has: heading }));
  await activate(link(page, "Expenses"));
  await expect(link(page, "Expense report")).toBeVisible();
}

test("an authorized download matches the trip report and a revoked reader cannot export it", async ({ page, browser }) => {
  const member = await browser.newPage();
  await expenses(page, "lead");
  await expenses(member, "guest");
  const path = `/api${await link(member, "Expense report").getAttribute("href")}`;
  const response = member.waitForResponse((res) => new URL(res.url()).pathname === path);
  await activate(link(member, "Expense report"));
  expect((await response).headers()["cache-control"]).toContain("no-store");
  const people = member.getByRole("region", { name: "By traveler" });
  await expect(people).toContainText(/Minh Lake.*\$3.33.*\$11.51.*\$1.50.*\$6.68/);
  await expect(people).toContainText(/Sơn Hill.*Former member.*-\$1.01/);
  await expect(people).toContainText(/An Park.*-\$5.67/);
  await expect(member.getByRole("region", { name: "Trip totals" })).toContainText("$10.01");
  expect(await people.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await activate(member.getByText("Included expenses (1)"));
  await expect(member.getByText('=Taxi, "Huế"')).toBeVisible();
  await activate(button(page, "Finalize settlement"));
  await activate(button(page, "Finalize"));
  await expect(member.getByText(/0 of 2 received/)).toBeVisible();
  await expect(member.getByText('=Taxi, "Huế"')).toBeVisible();

  const download = button(member, "Download CSV");
  await member.route(path, (route) => route.fulfill({ status: 503, json: { detail: "Retry" } }), { times: 1 });
  await activate(download);
  await expect(button(member, "Retry report")).toBeVisible();
  await expect(people).toHaveCount(0);
  await expect(download).toBeDisabled();
  await activate(button(member, "Retry report"));
  await expect(people).toBeVisible();
  const file = member.waitForEvent("download");
  await activate(download);
  const saved = await file;
  await expect(member.getByText('=Taxi, "Huế"')).toBeVisible();
  expect(saved.suggestedFilename()).toMatch(/^goplan-expenses-[\da-f-]+\.csv$/);
  const text = await readFile(await saved.path(), "utf8");
  expect(text).toContain("\uFEFFRecord,Currency");
  expect(text).toContain(`"Expense","USD","'=Taxi, ""Huế""","Exact amounts"`);
  expect(text).toContain('"10.01","11.51","0.00","1.50"');
  expect(text).toContain('"Sơn Hill"');
  expect(text).toContain('"Former","1.01","0.00","0.00",-1.01');
  expect(text).toContain('"5.67","Not sent"');
  expect(text.split("\r\n").filter((line) => line.startsWith('"Transfer"'))).toHaveLength(2);

  await activate(link(member, "Back to Expenses"));
  await activate(button(member, "I sent it"));
  await activate(button(member, "Confirm"));
  await activate(link(page, "Expense report"));
  await expect(page.getByText(/Awaiting confirmation/)).toBeVisible();
  await activate(link(member, "Expense report"));
  await expect(download).toBeEnabled();
  const late = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const downloads: string[] = [];
  member.on("download", (item) => downloads.push(item.suggestedFilename()));
  await member.route(path, async (route) => {
    const result = await route.fetch();
    pending.resolve();
    await late.promise;
    await route.fulfill({ response: result });
  }, { times: 1 });
  await activate(download);
  await pending.promise;
  await openTripSection(page, "Members");
  await activate(button(page, "Remove An Park"));
  await activate(button(page, "Remove"));
  await expect(member.getByText(/Trip access lost|Trip not found/)).toBeVisible();
  late.resolve();
  expect((await member.request.get(path)).status()).toBe(404);
  await expect(download).toHaveCount(0);
  expect(downloads).toEqual([]);
  await member.close();
});
