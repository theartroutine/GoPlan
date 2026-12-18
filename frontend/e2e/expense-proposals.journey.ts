import { expect, test, type Locator, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const proposals = (page: Page) => page.getByRole("region", { name: "Expense proposals" });

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function openExpenses(page: Page, role: "payer" | "lead") {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`proposal-${role}-${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  const heading = page.getByRole("heading", { name: "Harbor weekend", exact: true });
  await activate(page.getByRole("link").filter({ has: heading }));
  await activate(page.getByRole("link", { name: "Expenses", exact: true }));
  await expect(proposals(page)).toBeVisible();
}

async function fillProposal(page: Page, title: string) {
  await activate(button(page, "Propose expense"));
  await page.getByLabel("Expense name").fill(title);
  await page.getByLabel("Notes (optional)").fill("From the airport");
  await page.getByLabel("Amount you paid").fill("100000");
  await expect(page.getByRole("checkbox", { name: /Ari Park/ })).toBeDisabled();
  const other = page.getByRole("checkbox", { name: /Dana Day/ });
  if (test.info().project.use.hasTouch) await other.tap();
  else await other.press("Space");
  await expect(page.getByText("Split equally (3 selected)")).toBeVisible();
}

test("member outlay is private until the captain records one verified payment", async ({ page, browser }) => {
  // Keep refresh budgets separate across the two signed-in browser sessions.
  const device = test.info().project.use.hasTouch ? 62 : 60;
  const captainHeaders = { "X-Real-IP": `192.0.2.${device}` };
  await page.setExtraHTTPHeaders(captainHeaders);
  const payer = await browser.newPage({ extraHTTPHeaders: { "X-Real-IP": `192.0.2.${device + 1}` } });
  if (test.info().project.use.hasTouch) {
    await payer.addInitScript(() => Object.defineProperty(crypto, "randomUUID", { value: undefined }));
  }
  await openExpenses(payer, "payer");
  const path = `/api${new URL(payer.url()).pathname.replace(/expenses$/, "expense-proposals")}`;
  expect((await page.request.get(path)).status()).toBe(401);
  await expect(button(payer, "Add expense")).toHaveCount(0);
  await expect(proposals(payer)).toContainText("No pending proposals");
  const longName = "ế".repeat(119) + "🚕x";
  await fillProposal(payer, longName);
  await activate(button(payer, "Send proposal"));
  await expect(payer.getByRole("alert")).toContainText("120 characters");
  await expect(payer.getByLabel("Expense name")).toHaveValue(longName);
  await payer.getByLabel("Expense name").fill("Duplicate fare");
  await payer.getByLabel("Amount you paid").fill("1.5");
  await activate(button(payer, "Send proposal"));
  await expect(payer.getByLabel("Amount you paid")).toBeFocused();
  await payer.getByLabel("Amount you paid").fill("100000");

  // Drop the first success after Django commits, then retry the same draft.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await payer.route("**/expense-proposals", async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await gate;
    await route.fulfill({ status: 503, json: { detail: "Lost confirmation" } });
  }, { times: 1 });
  await activate(button(payer, "Send proposal"));
  await expect(button(payer, "Sending...")).toBeDisabled();
  release();
  await expect(payer.getByRole("alert")).toContainText("Lost confirmation");
  await expect(payer.getByLabel("Expense name")).toHaveValue("Duplicate fare");
  // An outside tap or Escape keeps the unsent proposal and its request ID.
  if (test.info().project.use.hasTouch) await payer.touchscreen.tap(8, 8);
  else await payer.keyboard.press("Escape");
  await expect(payer.getByRole("dialog")).toHaveCount(0);
  await activate(button(payer, "Resume proposal"));
  await expect(payer.getByLabel("Expense name")).toHaveValue("Duplicate fare");
  await activate(button(payer, "Send proposal"));
  await expect(proposals(payer)).toContainText("1 pending");
  await openExpenses(page, "lead");
  await expect(button(page, "Propose expense")).toHaveCount(0);
  await activate(proposals(page).getByRole("button", { name: /Duplicate fare/ }));
  await activate(button(page, "Reject proposal"));
  await expect(proposals(page)).toContainText("Rejected. Balances unchanged.");
  await page.reload();
  await expect(page.getByText("No expenses yet")).toBeVisible();
  await payer.reload();
  await payer.getByText("Decisions (1)").click();
  await expect(proposals(payer)).toContainText("Rejected");

  await fillProposal(payer, "Airport taxi");
  const submitted = payer.waitForResponse((response) =>
    new URL(response.url()).pathname === path && response.request().method() === "POST",
  );
  await activate(button(payer, "Send proposal"));
  const { id } = await (await submitted).json();
  const decisionPath = `${path}/${id}/decision`;
  const approval = { data: { decision: "APPROVED" } };
  expect((await payer.request.post(decisionPath, approval)).status()).toBe(403);
  await expect(proposals(payer)).toContainText("1 pending");
  await activate(button(page, "Refresh proposals"));
  await activate(proposals(page).getByRole("button", { name: /Airport taxi/ }));
  const review = page.getByRole("dialog", { name: "Airport taxi" });
  await expect(button(page, "Cancel")).toBeFocused();
  await expect(review).toContainText("From the airport");
  await expect(review).toContainText(/Ari Park paid 100[.,]000/);
  await expect(review).toContainText("one contribution");
  await expect(review).toContainText("As collector");
  await expect(review.getByRole("listitem")).toHaveCount(3);
  await expect(review.getByRole("listitem").nth(0)).toContainText(/Jo Kim.*33[.,]334/);
  await expect(review.getByRole("listitem").nth(1)).toContainText(/Ari Park.*33[.,]333/);
  await expect(review.getByRole("listitem").nth(2)).toContainText(/Robin Lee.*33[.,]333/);
  await expect(review).not.toContainText("Dana Day");
  expect(await review.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await activate(button(page, "Approve and record payment"));
  await expect(proposals(page)).toContainText("Approved. Payment recorded.");
  expect((await page.request.post(decisionPath, { ...approval, headers: captainHeaders })).status()).toBe(409);
  await expect(button(page, "Open Airport taxi")).toHaveCount(1);
  await activate(button(payer, "Open Airport taxi"));
  const detail = payer.getByRole("complementary", { name: "Expense details" });
  await expect(detail).toContainText(/Ari Park.*33[.,]333.*100[.,]000.*66[.,]667/);
  await expect(detail).not.toContainText("Dana Day");
  await expect(detail.getByRole("button", { name: /Edit contribution/ })).toHaveCount(0);
  await activate(button(payer, "Close expense details"));
  await payer.getByText("Decisions (2)").click();
  await expect(proposals(payer)).toContainText("Approved");

  await fillProposal(payer, "Later ride");
  await payer.getByText("Amounts", { exact: true }).click();
  await payer.getByLabel(/Amount for Ari Park/).fill("0");
  await payer.getByLabel(/Amount for Jo Kim/).fill("60000");
  await expect(button(payer, "Send proposal")).toBeDisabled();
  await payer.getByLabel(/Amount for Robin Lee/).fill("40000");
  await expect(payer.getByText("Shares match the total.")).toBeVisible();
  const later = payer.waitForResponse((response) => new URL(response.url()).pathname === path);
  await activate(button(payer, "Send proposal"));
  await expect(proposals(payer)).toContainText("1 pending");
  const laterProposal = await (await later).json();
  await activate(button(page, "Finalize settlement"));
  await expect(page.getByRole("alertdialog")).toContainText("Pending proposals are excluded");
  await activate(button(page, "Finalize"));
  await expect(button(page, "Reopen settlement")).toBeVisible();
  await page.reload();
  await activate(proposals(page).getByRole("button", { name: /Later ride/ }));
  await expect(page.getByRole("dialog")).toContainText(/Exact amounts.*Jo Kim.*60[.,]000.*Robin Lee.*40[.,]000/);
  await expect(button(page, "Approve and record payment")).toHaveCount(0);
  await expect(button(page, "Reject proposal")).toHaveCount(0);
  expect((await page.request.post(`${path}/${laterProposal.id}/decision`, { ...approval, headers: captainHeaders })).status()).toBe(409);
  await payer.reload();
  await expect(proposals(payer)).toContainText("Proposals are locked");
  await expect(button(payer, "Propose expense")).toHaveCount(0);
  await expect(payer.getByRole("region", { name: "Settlement transfer list" })).toContainText(/33[.,]334/);
  await payer.close();
});
