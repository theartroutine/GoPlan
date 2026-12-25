import { expect, test, type Locator, type Page } from "@playwright/test";

import { openTripSection, timelineLink } from "./responsive";

const phrase = crypto.randomUUID();
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });

async function activate(target: Locator) {
  // Unlike tap, press does not wait for a control that is disabled during a refresh.
  await expect(target).toBeEnabled();
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function openMembers(page: Page, role: "lead" | "left" | "next") {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`roster-${role}-${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  await activate(page.getByRole("link").filter({ has: page.getByRole("heading", { name: "Lantern harbor", exact: true }) }));
  await openTripSection(page, "Members");
  await expect(page.getByRole("heading", { name: "Members", level: 1 })).toBeVisible();
}

// Count this device's saved itineraries and documents without unlocking them.
async function offlineCopies(page: Page) {
  return page.evaluate(async () => {
    async function read(name: string, store: string, key: string) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => resolve(open.result);
      });
      try {
        if (!db.objectStoreNames.contains(store)) return undefined;
        return await new Promise<unknown>((resolve, reject) => {
          const get = db.transaction(store).objectStore(store).get(key);
          get.onerror = () => reject(get.error);
          get.onsuccess = () => resolve(get.result);
        });
      } finally {
        db.close();
      }
    }
    const itineraries = await read("goplan-itineraries", "snapshots", "current") as { records?: unknown[] } | undefined;
    const documents = await read("goplan-offline-documents", "files", "index") as { copies?: unknown[] } | undefined;
    return { itineraries: itineraries?.records?.length ?? 0, documents: documents?.copies?.length ?? 0 };
  });
}

async function confirmRemoval(page: Page, name: string) {
  await activate(button(page, `Remove ${name}`));
  const dialog = page.getByRole("alertdialog", { name: `Remove ${name}?` });
  await expect(dialog).toBeVisible();
  const response = page.waitForResponse((res) => res.request().method() === "DELETE" && /\/members\//.test(res.url()));
  await activate(dialog.getByRole("button", { name: "Remove", exact: true }));
  return (await response).json() as Promise<{ error_code?: string }>;
}

test("removing someone who already left keeps the captain's offline copies", async ({ page, browser }, info) => {
  const ip = info.project.use.hasTouch ? 20 : 10;
  const headers = (offset: number) => ({ "X-Real-IP": `203.0.113.${ip + offset}` });
  await page.setExtraHTTPHeaders(headers(0));
  // Hold the captain's Members list still while other sessions change the roster.
  await page.routeWebSocket(/\/ws\/realtime/, () => {});
  await openMembers(page, "lead");
  const members = page.url();

  await activate(timelineLink(page));
  const itinerary = button(page, /^Saved? offline itinerary$/);
  await activate(itinerary);
  const saveItinerary = page.getByRole("dialog", { name: "Offline itinerary", exact: true });
  await saveItinerary.getByLabel(/offline passphrase/i).fill(phrase);
  await activate(saveItinerary.getByRole("button", { name: "Save for offline" }));
  await expect(saveItinerary.getByRole("status")).toContainText("Saved.");
  await page.keyboard.press("Escape");
  await expect(saveItinerary).toBeHidden();
  await openTripSection(page, "Documents");
  await activate(button(page, "Save for offline"));
  await page.getByRole("dialog").getByLabel("Offline passphrase").fill(phrase);
  await activate(button(page, "Encrypt and save"));
  await expect(button(page, "Update offline copy")).toBeVisible();
  await page.goto(members);
  await expect(button(page, "Remove Sam Hill")).toBeVisible();
  expect(await offlineCopies(page)).toEqual({ itineraries: 1, documents: 1 });

  const left = await browser.newPage({ extraHTTPHeaders: headers(1) });
  await openMembers(left, "left");
  await activate(button(left, "Leave Trip"));
  await activate(left.getByRole("alertdialog", { name: "Leave this trip?" }).getByRole("button", { name: "Yes, leave" }));
  await expect(left).toHaveURL(/\/$/);
  await left.close();

  expect(await confirmRemoval(page, "Sam Hill")).toMatchObject({ error_code: "MEMBER_NOT_FOUND" });
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Sam Hill is no longer a member of this trip.");
  await expect(button(page, "Remove Sam Hill")).toHaveCount(0);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(button(page, "Remove Rowan Ng")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await offlineCopies(page)).toEqual({ itineraries: 1, documents: 1 });

  // Real access loss: the captain hands over in another tab, then the new captain removes them.
  const handoff = await page.context().newPage();
  const invitations = Promise.withResolvers<void>();
  await handoff.route("**/invitations", async (route) => {
    await invitations.promise;
    await route.continue();
  });
  await handoff.goto(members);
  // Finish loading invitations while the button is held down. It must not move away from the press.
  const loading = handoff.getByText("Loading pending invitations...");
  await expect(loading).toBeVisible();
  const transfer = await button(handoff, "Transfer captaincy").boundingBox();
  if (!transfer) throw new Error("Transfer captaincy is not on screen");
  const point = { x: transfer.x + transfer.width / 2, y: transfer.y + transfer.height / 2 };
  const input = await handoff.context().newCDPSession(handoff);
  const touch = info.project.use.hasTouch;
  if (touch) await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  else {
    await handoff.mouse.move(point.x, point.y);
    await handoff.mouse.down();
  }
  invitations.resolve();
  await expect(loading).toHaveCount(0);
  if (touch) await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  else await handoff.mouse.up();
  await expect(handoff.getByRole("alertdialog")).toHaveAccessibleName("Transfer captaincy?");
  const select = handoff.getByRole("combobox", { name: "New captain" });
  await select.selectOption({ label: await select.getByRole("option", { name: /Rowan Ng/ }).innerText() });
  await activate(button(handoff, "Confirm transfer"));
  await expect(button(handoff, "Leave Trip")).toBeVisible();
  await handoff.close();
  const next = await browser.newPage({ extraHTTPHeaders: headers(2) });
  await openMembers(next, "next");
  expect(await confirmRemoval(next, "Alex Lake")).toEqual({});
  await expect(button(next, "Remove Alex Lake")).toHaveCount(0);
  await next.close();
  expect(await offlineCopies(page)).toEqual({ itineraries: 1, documents: 1 });

  expect(await confirmRemoval(page, "Rowan Ng")).toMatchObject({ error_code: "TRIP_NOT_FOUND" });
  await expect(page.getByRole("alert").filter({ hasText: "Trip access lost. Reload to try again." })).toBeVisible();
  await expect.poll(() => offlineCopies(page)).toEqual({ itineraries: 0, documents: 0 });
});
