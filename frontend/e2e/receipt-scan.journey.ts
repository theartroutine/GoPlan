import { expect, test, type Locator, type Page } from "@playwright/test";

import { openTripSection } from "./responsive";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const scanner = (page: Page) => page.getByRole("region", { name: "Receipt scanner" });

async function activate(target: Locator) {
  await expect(target).toBeEnabled();
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function expenses(page: Page, role: string, offset: number) {
  const ip = (test.info().project.use.hasTouch ? 225 : 220) + offset;
  await page.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${ip}` });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`scan-${role}-${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  const heading = page.getByRole("heading", { name: "Coastal lunch", exact: true });
  await activate(page.getByRole("link").filter({ has: heading }));
  await activate(page.getByRole("link", { name: "Expenses", exact: true }));
  if (role === "lead") await expect(page.getByRole("region", { name: "Expense proposals" })).toContainText("1 pending");
  else await expect(page.getByText("No pending proposals.")).toBeVisible();
}

async function choose(page: Page, vietnamese = false) {
  const image = await page.evaluate((vie) => {
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 480;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 960, 480);
    ctx.fillStyle = "black";
    ctx.font = "bold 50px sans-serif";
    ctx.fillText("MOON CAFE", 55, 85);
    ctx.font = "44px sans-serif";
    ctx.fillText("TABLE 12", 55, 170);
    ctx.fillText("PRIVATE 67594", 55, 255);
    ctx.fillText(vie ? "TỔNG CỘNG 120.000 VND" : "TOTAL 120.000 VND", 55, 370);
    return canvas.toDataURL(vie ? "image/jpeg" : "image/png").split(",")[1];
  }, vietnamese);
  const picker = page.waitForEvent("filechooser");
  await activate(button(page, vietnamese ? "Take photo" : "Choose receipt"));
  const chooser = await picker;
  if (vietnamese) expect(await chooser.element().getAttribute("capture")).toBe("environment");
  await chooser.setFiles({
    name: vietnamese ? "private.jpg" : "private.png",
    mimeType: vietnamese ? "image/jpeg" : "image/png", buffer: Buffer.from(image, "base64"),
  });
  await expect(scanner(page).getByRole("img")).toBeVisible();
  await expect(page.getByLabel("Expense name")).toHaveValue("");
}

async function loseResponse(page: Page, suffix: string) {
  let dropped = false;
  await page.route(`**/${suffix}`, async (route) => {
    if (dropped || route.request().method() !== "POST") return route.continue();
    dropped = true;
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await route.fulfill({ status: 503, json: { detail: "Confirmation lost" } });
  });
}

test("local scan stays private until reviewed and approved by the new captain", async ({ page, browser }) => {
  await expenses(page, "payer", 0);
  if (test.info().project.use.hasTouch) {
    await page.evaluate(() => document.documentElement.classList.add("dark"));
  }
  const writes: string[] = [];
  const metrics: unknown[] = [];
  const accepted: number[] = [];
  page.on("response", (response) => {
    if (response.url().endsWith("/receipt-scans")) accepted.push(response.status());
  });
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    if (request.url().endsWith("/receipt-scans")) metrics.push(request.postDataJSON());
    if (/\/(expenses|expense-proposals)$/.test(request.url())) writes.push(request.postData() ?? "");
  });
  await activate(button(page, "Propose expense"));
  await activate(button(page, "Scan a receipt"));
  const invalid = scanner(page).locator("input[type=file]").first();
  await invalid.setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: Buffer.from("invalid") });
  await expect(scanner(page).getByRole("alert")).toContainText("readable JPEG");
  await choose(page);
  await page.getByLabel("Receipt language").selectOption("eng");
  await page.route("**/receipt-ocr/eng", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await activate(button(page, "Scan receipt"));
  await expect(scanner(page).getByRole("alert")).toContainText("Could not read");
  await activate(button(page, "Scan again"));
  await expect(scanner(page)).toContainText(/MOON CAFE.*120000 VND/, { timeout: 35000 });
  await expect.poll(() => metrics).toEqual([
    { outcome: "failed", latency_ms: expect.any(Number), retry: false },
    { outcome: "read", latency_ms: expect.any(Number), retry: true },
  ]);
  await expect.poll(() => accepted).toEqual([200, 200]);
  await activate(button(page, "Use scanned details"));
  const title = page.getByLabel("Expense name");
  await expect(title).toHaveValue("MOON CAFE");
  await expect(page.getByLabel("Amount you paid")).toHaveValue("120000");
  await title.fill("Lunch at Moon");
  await page.getByLabel("Amount you paid").fill("120001");
  for (const name of [/Jun Sea/, /Sky Brook/]) await page.getByRole("checkbox", { name }).uncheck();
  await expect(page.getByText("Split equally (3 selected)")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Cam Bay/ })).toBeDisabled();
  await page.getByText("Percentages", { exact: true }).click();
  for (const [name, share] of [["Bo Hill", "25"], ["Cam Bay", "25"], ["May Lake", "50"]]) {
    await page.getByLabel(new RegExp(`Percentage for ${name}`)).fill(share);
  }
  await activate(button(page, "Send proposal"));
  const confirmed = page.getByRole("checkbox", { name: /I checked/ });
  await expect(confirmed).toBeFocused();
  expect(writes).toEqual([]);
  await confirmed.check();
  expect(await page.getByRole("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await loseResponse(page, "expense-proposals");
  await activate(button(page, "Send proposal"));
  await expect(page.getByRole("alert")).toContainText("Confirmation lost");
  await activate(button(page, "Send proposal"));
  await expect(page.getByRole("region", { name: "Expense proposals" })).toContainText("1 pending");
  expect(writes).toHaveLength(2);
  expect(writes[0]).toBe(writes[1]);
  expect(writes[0]).not.toMatch(/PRIVATE|67594|private.png|MOON CAFE/);
  await expect(page.getByText("No expenses yet")).toBeVisible();

  const next = await browser.newPage();
  const lead = await browser.newPage();
  await expenses(next, "next", 1);
  await expenses(lead, "lead", 2);
  await openTripSection(lead, "Members");
  await activate(button(lead, "Transfer captaincy"));
  const select = lead.getByRole("combobox", { name: "New captain" });
  await select.selectOption({ label: await select.getByRole("option", { name: /May Lake/ }).innerText() });
  await activate(button(lead, "Confirm transfer"));
  await expect(button(lead, "Leave Trip")).toBeVisible();
  await activate(lead.getByRole("link", { name: "Expenses", exact: true }));
  await expect(lead.getByText("No pending proposals.")).toBeVisible();
  await expect(next.getByRole("button", { name: /Lunch at Moon/ })).toBeVisible();
  await activate(next.getByRole("button", { name: /Lunch at Moon/ }));
  const review = next.getByRole("dialog");
  await expect(review).toContainText("Percentage split (3)");
  await expect(review).toContainText(/May Lake.*60[.,]001/);
  await expect(review).toContainText("one contribution");
  await expect(review).not.toContainText("PRIVATE");
  await activate(button(next, "Approve and record payment"));
  await expect(next.getByText("Approved. Payment recorded.")).toBeVisible();
  await activate(button(page, "Open Lunch at Moon"));
  await expect(page.getByRole("complementary", { name: "Expense details" })).toContainText(/Cam Bay.*30[.,]000.*120[.,]001/);
  await lead.close();
  await activate(button(next, "Add expense").first());
  await activate(button(next, "Scan a receipt"));
  await choose(next, true);
  await activate(button(next, "Scan receipt"));
  await expect(scanner(next)).toContainText(/120000 VND/, { timeout: 35000 });
  await activate(button(next, "Use scanned details"));
  await next.getByLabel("Expense name").fill("Cafe supplies");
  await next.getByRole("checkbox", { name: /I checked/ }).check();
  // The committed write triggers a real dashboard refresh. Its controls
  // stay disabled until that authorized read finishes, even after a 503.
  const refreshed = next.waitForResponse((res) =>
    res.url().endsWith("/expenses") && res.url().includes("/api/trips/") && res.request().method() === "GET",
  );
  await loseResponse(next, "expenses");
  await activate(button(next, "Create expense"));
  await expect(next.getByRole("dialog").getByRole("alert")).toContainText("Confirmation lost");
  expect((await refreshed).status()).toBe(200);
  await expect(next.getByRole("checkbox", { name: /I checked/ })).toBeChecked();
  const replay = next.waitForResponse((res) => res.url().endsWith("/expenses") && res.request().method() === "POST");
  await activate(button(next, "Create expense"));
  expect((await replay).status()).toBe(201);
  await expect(next.getByRole("dialog", { name: "Add expense" })).toBeHidden();
  await next.reload();
  await expect(button(next, "Open Cafe supplies")).toHaveCount(1);
  await next.close();

  await activate(button(page, "Close expense details"));
  await activate(button(page, "Propose expense"));
  await activate(button(page, "Scan a receipt"));
  await choose(page);
  const gate = Promise.withResolvers<void>();
  await page.route("**/receipt-worker.js", async (route) => {
    await gate.promise;
    await route.abort();
  });
  await activate(button(page, "Scan receipt"));
  await activate(button(page, "Cancel scan"));
  gate.resolve();
  await expect(scanner(page).getByRole("img")).toHaveCount(0);
  await expect(page.getByLabel("Expense name")).toHaveValue("");
  await page.getByLabel("Expense name").fill("Manual fare");
  await page.getByLabel("Amount you paid").fill("10000");
  await expect(button(page, "Send proposal")).toBeEnabled();
  await expect.poll(() => metrics).toContainEqual({ outcome: "cancelled", latency_ms: expect.any(Number), retry: false });
});
