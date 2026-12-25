import { expect, test, type Locator, type Page, type Request } from "@playwright/test";

import { openTripSection } from "./responsive";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function openMembers(page: Page, role: string, trip = "Coast weekend") {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`handoff-${role}-${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  await activate(page.getByRole("link").filter({ has: page.getByRole("heading", { name: trip, exact: true }) }));
  await openTripSection(page, "Members");
  await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
}

test("only the confirmed successor can manage the trip, and the former captain can leave", async ({ page, browser }) => {
  const ip = test.info().project.use.hasTouch ? 84 : 80;
  const headers = (offset: number) => ({ "X-Real-IP": `192.0.2.${ip + offset}` });
  await page.setExtraHTTPHeaders(headers(0));
  const next = await browser.newPage({ extraHTTPHeaders: headers(1) });
  const rider = await browser.newPage({ extraHTTPHeaders: headers(2) });
  await openMembers(next, "next");
  await openMembers(rider, "rider");
  await activate(rider.getByRole("link", { name: "Expenses", exact: true }));
  await expect(button(rider, "Propose expense")).toBeEnabled();
  await activate(button(rider, "Propose expense"));
  const draft = rider.getByLabel("Expense name");
  await draft.fill("Unsent bus fare");
  await openMembers(page, "lead", "Solo lake");
  const trigger = button(page, "Transfer captaincy");
  await expect(trigger).toHaveCount(0);
  await expect(page.getByText(/Invite another member/)).toBeVisible();
  const tripPath = new URL(next.url()).pathname.replace(/\/members$/, "");
  const api = `/api${tripPath}`;
  // Route this trip's reads before the page opens. Holding them later is then a single step
  // that cannot overlook a read already on its way.
  const passed: Request[] = [];
  let holding = false;
  let conflicted = false;
  const held = Promise.withResolvers<void>();
  await page.route(`**${api}`, async (route) => {
    if (holding && !conflicted) await held.promise;
    else passed.push(route.request());
    await route.continue();
  });
  const joined = Promise.withResolvers<void>();
  let edited = false;
  let hinted = false;
  page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    const message = String(payload);
    if (!message.includes(tripPath.split("/").at(-1)!)) return;
    if (message.includes('"trip.subscribed"')) joined.resolve();
    hinted ||= edited && message.includes('"trip.invalidated"');
  }));
  await page.goto(next.url());
  await expect(button(next, "Transfer captaincy")).toHaveCount(0);
  await expect(button(page, "Leave Trip")).toHaveCount(0);
  await activate(trigger);
  await expect(button(page, "Cancel")).toBeFocused();
  await activate(button(page, "Cancel"));
  await expect(trigger).toBeFocused();
  await activate(trigger);
  const dialog = page.getByRole("alertdialog");
  const confirm = button(page, "Confirm transfer");
  await expect(confirm).toBeDisabled();
  const select = page.getByRole("combobox", { name: "New captain" });
  await select.selectOption({ label: await select.getByRole("option", { name: /Casey Park/ }).innerText() });
  await expect(dialog).toContainText(/Casey Park .*will manage/);
  await expect(dialog).toContainText("lose captain controls immediately");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Another session edits the trip after this captain reviewed the recipient. Hold the
  // reads its hint starts, so this confirmation still carries the reviewed version.
  // A read that started earlier could also bring the edit, so let those finish first.
  await joined.promise;
  holding = true;
  for (const read of passed) await (await read.response())?.finished();
  page.on("response", (r) => { conflicted ||= r.url().endsWith("/transfer-captaincy") && r.status() === 409; });
  const detail = (r: Request) => new URL(r.url()).pathname === api;
  const hintedRead = page.waitForRequest((r) => hinted && detail(r));
  edited = true;
  expect((await page.request.patch(api, { headers: headers(0), data: { description: "New plans" } })).status()).toBe(200);
  await hintedRead;
  const stale = page.waitForResponse((r) => r.url().endsWith("/transfer-captaincy"));
  const reread = page.waitForRequest((r) => conflicted && detail(r));
  await activate(confirm);
  expect((await stale).status()).toBe(409);
  const current = await (await reread).response();
  expect(current?.status()).toBe(200);
  expect((await current?.json()).trip.description).toBe("New plans");
  held.resolve();
  await expect(dialog).toBeHidden();
  await activate(trigger);
  await expect(confirm).toBeDisabled();
  await select.selectOption({ label: await select.getByRole("option", { name: /Casey Park/ }).innerText() });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/transfer-captaincy", async (route) => {
    await gate;
    await route.fulfill({ status: 503, json: { detail: "Unavailable" } });
  }, { times: 1 });
  await activate(confirm);
  await expect(button(page, "Transferring…")).toBeDisabled();
  release();
  await expect(dialog.getByRole("alert")).toContainText("Try again");
  const rosterRefresh = rider.waitForResponse((response) => new URL(response.url()).pathname === api);
  await activate(confirm);
  await expect(button(page, "Leave Trip")).toBeVisible();
  await expect(trigger).toHaveCount(0);
  await expect(button(page, "Invite")).toHaveCount(0);
  await expect(button(next, "Transfer captaincy")).toBeVisible();
  await expect(button(next, "Leave Trip")).toHaveCount(0);
  expect((await rosterRefresh).status()).toBe(200);
  await expect(draft).toHaveValue("Unsent bus fare");
  await activate(button(rider, "Cancel"));
  await activate(button(rider, "Discard"));
  await openTripSection(rider, "Members");
  await expect(button(rider, "Invite")).toHaveCount(0);
  await expect(rider.getByText("Captain", { exact: true }).locator("..")).toContainText("Casey Park");
  expect((await page.request.post(`${api}/start`, { headers: headers(0) })).status()).toBe(403);
  expect((await next.request.post(`${api}/leave`, { headers: headers(1) })).status()).toBe(400);
  await next.reload();
  await activate(button(next, "Invite by link"));
  await expect(next.getByRole("dialog")).toContainText("Create link");
  await next.close();
  const signedInAgain = await browser.newPage({ extraHTTPHeaders: headers(3) });
  await openMembers(signedInAgain, "next");
  await expect(button(signedInAgain, "Remove Mika Lin")).toBeVisible();
  await page.reload();
  await activate(button(page, "Leave Trip"));
  await activate(button(page, "Yes, leave"));
  await expect(page).toHaveURL("/");
  await signedInAgain.reload();
  await expect(signedInAgain.getByText("2 members in this trip")).toBeVisible();
  await signedInAgain.close();
  await rider.close();
});
