import { expect, test, type Locator, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const trips = (page: Page) => page.getByRole("main").getByRole("link").filter({ has: page.getByRole("heading", { level: 2 }) });
const card = (page: Page, name: string) =>
  page.getByRole("main").getByRole("link").filter({ has: page.getByRole("heading", { name, exact: true }) });

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function signIn(page: Page, role: "lead" | "traveler") {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`access-${role}-${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  await expect(page.getByRole("heading", { name: "My Trips", level: 1 })).toBeVisible();
}

async function removeTraveler(page: Page, trip: string) {
  await page.goto(`${trip}/members`);
  await activate(button(page, "Remove Sam Hill"));
  const dialog = page.getByRole("alertdialog", { name: "Remove Sam Hill?" });
  const response = page.waitForResponse((res) => res.request().method() === "DELETE" && /\/members\//.test(res.url()));
  await activate(dialog.getByRole("button", { name: "Remove", exact: true }));
  expect((await response).ok()).toBe(true);
}

test("My Trips drops a trip when its captain removes the traveler", async ({ page, browser }, info) => {
  const ip = info.project.use.hasTouch ? 220 : 210;
  const headers = (offset: number) => ({ "X-Real-IP": `203.0.113.${ip + offset}` });
  await page.setExtraHTTPHeaders(headers(0));
  // Lose the next removal notice together with the connection that carried it.
  await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        this.addEventListener("open", () => document.body.setAttribute("data-socket", "open"));
        this.addEventListener("close", () => document.body.setAttribute("data-socket", "closed"));
        this.addEventListener("message", (event) => {
          if (!document.body?.hasAttribute("data-drop-removal")) return;
          if (JSON.parse(event.data).notification?.notification_type !== "TRIP_MEMBER_REMOVED") return;
          document.body.removeAttribute("data-drop-removal");
          event.stopImmediatePropagation();
          this.close();
        });
      }
    };
  });
  await signIn(page, "traveler");
  await expect(page.locator("body")).toHaveAttribute("data-socket", "open");

  await page.getByRole("searchbox").fill("Quay");
  await activate(button(page, "Search trips"));
  // The filter links carry the search once it is in the URL.
  await expect(page).toHaveURL(/\/\?q=Quay$/);
  await activate(page.getByRole("link", { name: "Planning", exact: true }));
  await expect(page).toHaveURL(/\/\?status=PLANNING&q=Quay$/);
  await expect(trips(page)).toHaveCount(20);
  await activate(button(page, "Load more trips"));
  await expect(trips(page)).toHaveCount(22);
  const lanterns = card(page, "Quay lanterns");
  await expect(lanterns).toContainText("Hoi An");
  await expect(lanterns).toContainText("/person");
  const [lanternsPath, boatsPath] = await Promise.all([
    lanterns.getAttribute("href"), card(page, "Quay boats").getAttribute("href"),
  ]);

  // Opening old notices must not hide a trip the traveler has rejoined.
  await activate(button(page, "Notifications"));
  await expect(page.getByRole("dialog", { name: "Notifications" })).toContainText("You were removed from Quay market");
  await page.keyboard.press("Escape");
  await expect(card(page, "Quay market")).toBeVisible();
  await lanterns.focus();

  const lead = await browser.newPage({ extraHTTPHeaders: headers(1) });
  await signIn(lead, "lead");
  await removeTraveler(lead, lanternsPath!);
  await expect(lanterns).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText("Hoi An");
  await expect(page.getByRole("main")).not.toContainText("/person");
  await expect(trips(page)).toHaveCount(21);
  await expect(card(page, "Quay boats")).toBeFocused();
  await expect(card(page, "Quay market")).toBeVisible();
  await expect(page).toHaveURL(/\/\?status=PLANNING&q=Quay$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await activate(page.getByRole("link", { name: "Reset filters" }));
  await expect(page.getByRole("link", { name: /Planning ·.*Quay boats/ })).toBeVisible();
  await expect(card(page, "Quay boats")).toBeVisible();
  await activate(button(page, "Load more trips"));
  await expect(trips(page)).toHaveCount(21);

  // Lose page two and the removal notice after page one included Quay boats.
  // Hold the next ticket so reconnect cannot mask a stale retry.
  const pending = Promise.withResolvers<void>();
  const drop = Promise.withResolvers<void>();
  const reconnect = Promise.withResolvers<void>();
  await page.route("**/api/realtime/ws-ticket", async (route) => {
    await reconnect.promise;
    await route.continue();
  });
  await page.route("**/api/trips?cursor=*", async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    pending.resolve();
    await drop.promise;
    await route.abort("internetdisconnected");
  }, { times: 1 });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await pending.promise;
  await page.evaluate(() => document.body.setAttribute("data-drop-removal", ""));
  await removeTraveler(lead, boatsPath!);
  await expect(page.locator("body")).toHaveAttribute("data-socket", "closed");
  drop.resolve();
  await expect(card(page, "Quay boats")).toHaveCount(0);
  await expect(trips(page)).toHaveCount(20);
  await expect(card(page, "Quay market")).toBeVisible();
  const reconnected = page.waitForEvent("websocket", (ws) => ws.url().endsWith("/ws/realtime"));
  reconnect.resolve();
  await reconnected;
  await expect(page.getByRole("main").getByRole("link", { name: /Quay boats/ })).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText("Can Tho");
  await expect(trips(page)).toHaveCount(20);
  await lead.close();
});
