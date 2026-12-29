import { expect, test, type Page } from "@playwright/test";

import { logOutFromTrip, timelineLink } from "./responsive";

test("offline launch has a public shell and no saved trips by default", async ({ page, context }) => {
  await page.goto("/login");
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const worker = await page.evaluate(async () => {
    const registrations = await navigator.serviceWorker.getRegistrations();
    return registrations.map((registration) => [new URL(registration.scope).pathname, new URL(registration.active!.scriptURL).pathname]);
  });
  expect(worker).toEqual([["/", "/sw.js"]]);
  await page.close();
  await context.setOffline(true);
  const cold = await context.newPage();
  await cold.goto("/");
  await expect(cold.getByText("No saved trips on this device.")).toBeVisible();
  await expect(cold.getByText(/No offline documents/)).toBeVisible();
  const trip = "/trips/00000000-0000-4000-8500-000000000001";
  const tool = await context.newPage();
  await tool.goto(trip + "/documents");
  await expect(tool.getByRole("heading", { level: 2 }).first()).toHaveText("Offline documents");
  await expect(tool.getByText(/No offline documents/)).toBeVisible();
  await tool.goto(trip + "/checklist?filter=mine");
  await expect(tool.getByRole("heading", { level: 1 })).toHaveText("Checklist needs a connection");
  await expect(tool.getByText("No saved trips on this device.")).toBeVisible();
  await tool.close();
  for (const url of ["/join", "/share/memories/example", "/trips/create", "/api/auth/me"]) {
    const other = await context.newPage();
    await expect(other.goto(url)).rejects.toThrow();
    await other.close();
  }
  await cold.evaluate(async () => {
    for (const key of await caches.keys()) await (await caches.open(key)).delete("/offline-reader.js");
  });
  await cold.reload();
  await expect(cold.getByText(/Offline files unavailable/)).toBeVisible();
});

async function openOfflineItinerary(page: Page) {
  const trigger = page.getByRole("button", { name: /^Saved? offline itinerary$/ });
  if (test.info().project.use.hasTouch) await trigger.tap();
  else await trigger.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Offline itinerary", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openKyoto(page: Page, account: string) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`today-${account}-${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const heading = page.getByRole("heading", { name: "Kyoto mornings", exact: true });
  await page.getByRole("link").filter({ has: heading }).click();
}

for (const role of ["lead", "member"]) {
  test(`Save offline stays under the press while Timeline checks permissions for a ${role}`, async ({ page }, info) => {
    const phone = info.project.use.hasTouch;
    await page.setExtraHTTPHeaders({ "X-Real-IP": phone ? "203.0.113.150" : "203.0.113.151" });
    // Keep the Overview read cached without a subscription handshake invalidating it.
    await page.routeWebSocket(/\/ws\/realtime/, () => {});
    await openKyoto(page, role);
    await expect(page.getByRole("button", { name: "Today", exact: true })).toBeVisible();
    const release = Promise.withResolvers<void>();
    await page.route("**/api/trips/*/timeline", async (route) => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    await timelineLink(page).click();
    const preview = page.getByText("Checking for timeline updates...");
    const save = page.getByRole("button", { name: "Save offline itinerary" });
    const add = page.getByRole("button", { name: "Add day", exact: true });
    await expect(preview).toBeVisible();
    await expect(add).toHaveCount(0);
    await expect(save).toBeInViewport({ ratio: 1 });
    const before = await save.boundingBox();
    if (!before) throw new Error("Save offline is not on screen");
    const input = phone ? await page.context().newCDPSession(page) : null;
    if (input) {
      const point = { x: before.x + before.width / 2, y: before.y + before.height / 2 };
      await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    } else {
      await save.focus();
      await page.keyboard.down("Space");
    }
    release.resolve();
    await expect(preview).toBeHidden();
    await expect(add).toHaveCount(role === "lead" ? 1 : 0);
    const after = await save.boundingBox();
    if (input) await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    else await page.keyboard.up("Space");
    expect.soft(after).toEqual(before);
    await expect(page.getByRole("dialog")).toHaveAccessibleName("Offline itinerary");
    await expect(page.getByRole("button", { name: "Save for offline" })).toBeEnabled();
  });
}

async function saveTrip(page: Page, passphrase: string, scenario: "read" | "tabs" | "session") {
  const phone = test.info().project.use.hasTouch;
  await openKyoto(page, `${phone ? "member" : "lead"}-offline-${scenario}`);
  await timelineLink(page).click();
  const dialog = await openOfflineItinerary(page);
  if (scenario === "read") {
    await dialog.getByRole("button", { name: "Save for offline" }).click();
    const input = dialog.getByLabel(/offline passphrase/i);
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(dialog.getByRole("alert")).toHaveText("Use at least 12 characters.");
  }
  await page.evaluate(async () => {
    for (const key of await caches.keys()) await (await caches.open(key)).delete("/offline-store.js");
  });
  await page.getByLabel(/offline passphrase/i).fill(passphrase);
  await page.getByRole("button", { name: "Save for offline" }).click();
  await expect(dialog.getByRole("status")).toContainText("Saved.");
  await expect(dialog.getByText(/Last sync/)).toBeVisible();
  return dialog;
}

test("saved plans reopen locked from home and Timeline, then recheck membership", async ({ page, context }, info) => {
  const phone = info.project.use.hasTouch;
  const passphrase = crypto.randomUUID();
  await context.setExtraHTTPHeaders({ "X-Real-IP": phone ? "192.0.2.237" : "192.0.2.238" });
  await context.clock.setFixedTime(new Date("2030-06-01T14:59:00Z"));
  await saveTrip(page, passphrase, "read");
  await expect(page).toHaveURL(/\/trips\/[^/]+\/timeline$/);
  const timeline = page.url();
  const update = page.getByRole("button", { name: "Update offline copy" });
  await context.clock.setFixedTime(new Date("2030-06-01T14:59:30Z"));
  await page.route("**/api/trips/*/timeline", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace("North gate", "South gate") });
  }, { times: 1 });
  await page.getByLabel(/offline passphrase/i).fill(passphrase);
  await update.click();
  await expect(page.getByText(/Last sync/)).toContainText("59:30");
  // Simulate a quota error at the actual IDB write after a successful read.
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name !== "snapshots") return original.apply(this, args);
      IDBObjectStore.prototype.put = original;
      throw new DOMException("Simulated quota exhaustion", "QuotaExceededError");
    };
  });
  await page.getByLabel(/offline passphrase/i).fill(passphrase);
  await update.click();
  await expect(page.getByText(/Not enough space/)).toBeVisible();
  await page.route("**/api/trips/*/timeline", (route) => route.fulfill({ status: 503, json: {} }));
  await page.getByLabel(/offline passphrase/i).fill(passphrase);
  await update.click();
  await expect(page.getByText(/Could not save\./)).toBeVisible();

  const privateStorage = await page.evaluate(async () => {
    const state = await new Promise<{ records: { data: ArrayBuffer }[] }>((resolve, reject) => {
      const db = indexedDB.open("goplan-itineraries");
      db.onerror = reject;
      db.onsuccess = () => {
        const read = db.result.transaction("snapshots").objectStore("snapshots").get("current");
        read.onsuccess = () => resolve(read.result);
        db.result.close();
      };
    });
    const [record] = state.records;
    return state.records.length === 1 && record.data instanceof ArrayBuffer &&
      Object.keys(state).sort().join() === "owner,records,revision,salt" &&
      Object.keys(record).sort().join() === "data,iv,membership,savedAt,tripId" &&
      !/Breakfast|Kyoto|access_token|refresh_token|Bearer |eyJ[a-zA-Z0-9_-]+\./.test(
        JSON.stringify([localStorage, sessionStorage, state]) + new TextDecoder().decode(record.data));
  });
  expect(privateStorage).toBe(true);
  const assets = await page.evaluate(async () => {
    const result = [];
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) result.push(new URL(request.url).pathname);
    }
    return result.sort();
  });
  expect(assets).toEqual([
    "/offline-document-store.js", "/offline-documents.js", "/offline-reader.js", "/offline-store.js", "/offline.html",
  ]);
  await page.close();
  await context.setOffline(true);
  await context.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  const cold = await context.newPage();
  const unlock = async (phrase: string) => {
    await cold.getByLabel("Offline passphrase").fill(phrase);
    const button = cold.getByRole("button", { name: "Unlock saved trips" });
    if (phone) await button.tap();
    else await button.press("Enter");
  };
  await cold.goto("/");
  await expect(cold.getByText("Breakfast")).toHaveCount(0);
  await unlock(crypto.randomUUID());
  await expect(cold.getByRole("alert")).toContainText("Could not unlock");
  await unlock(passphrase);
  await expect(cold.getByText("Meet at South gate")).toBeVisible();
  await expect(cold.getByText("Today · Sat, Jun 1, 2030")).toBeVisible();
  await expect(cold.getByText("07:00–08:00")).toBeVisible();
  await expect(cold.getByText("Kyoto Station")).toBeVisible();
  await expect(cold.getByText(/Last sync .*Expires .*Asia\/Tokyo/)).toBeVisible();
  await cold.getByRole("button", { name: "Lock trips" }).click();
  await expect(cold.getByRole("heading", { name: "Schedule" })).toBeFocused();
  await expect(cold.getByText("Breakfast")).toHaveCount(0);
  expect(await cold.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  await context.clock.setFixedTime(new Date("2030-06-01T15:01:00Z"));
  await cold.goto(timeline);
  await expect(cold).toHaveURL(timeline);
  await unlock(passphrase);
  await expect(cold.getByText("Today · Sun, Jun 2, 2030")).toBeVisible();
  // Only the online save button may ignore document changes. The reader must relock.
  const message = await cold.evaluate(async () => {
    const path = "/offline-document-store.js";
    const store: typeof import("../public/offline-document-store") = await import(path);
    const channel = new BroadcastChannel("goplan-offline");
    const received = new Promise<unknown>((resolve) => { channel.onmessage = (event) => resolve(event.data); });
    await store.lockDocuments();
    const data = await received;
    channel.close();
    return data;
  });
  expect(message).toBe("documents-only");
  await expect(cold.getByText("Breakfast")).toHaveCount(0);
  await unlock(passphrase);
  await expect(cold.getByText("Breakfast")).toBeVisible();
  await cold.reload();
  await expect(cold.getByText("Breakfast")).toHaveCount(0);
  await unlock(passphrase);
  await expect(cold.getByText("Breakfast")).toBeVisible();

  await expect(cold).toHaveURL(timeline);
  await context.setOffline(false);
  await expect(cold).toHaveURL(timeline);
  const restored = await openOfflineItinerary(cold);
  await expect(restored.getByText(/Last sync/)).toBeVisible();
  await cold.keyboard.press("Escape");
  await expect(restored).toBeHidden();
  await expect(cold.getByRole("button", { name: "Saved offline itinerary" })).toContainText("Saved");
  await expect(cold.getByText("South gate")).toHaveCount(0);
  await context.setOffline(true);
  await cold.reload();
  await unlock(passphrase);
  await expect(cold.getByText("Breakfast")).toBeVisible();
  await cold.route("**/api/trips/*", (route) => route.fulfill({ status: 404, json: { error_code: "TRIP_NOT_FOUND" } }));
  await context.setOffline(false);
  await expect(cold.getByText("Trip not found or you are not a member.")).toBeVisible();
  await context.setOffline(true);
  await cold.reload();
  await expect(cold.getByText("No saved trips on this device.")).toBeVisible();
});

test("another tab can remove a copy during update and logout invalidates saved trips", async ({ page, context }, info) => {
  await context.setExtraHTTPHeaders({ "X-Real-IP": info.project.use.hasTouch ? "198.51.100.237" : "198.51.100.238" });
  const phrase = crypto.randomUUID();
  const dialog = await saveTrip(page, phrase, "tabs");
  const other = await context.newPage();
  await other.goto(page.url());
  const otherDialog = await openOfflineItinerary(other);
  await expect(otherDialog.getByText(/Last sync/)).toBeVisible();
  async function holdUpdate() {
    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route("**/api/trips/*/timeline", async (route) => {
      const response = await route.fetch();
      waiting.resolve();
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await page.getByLabel(/offline passphrase/i).fill(phrase);
    await page.getByRole("button", { name: "Update offline copy" }).click();
    await waiting.promise;
    return release.resolve;
  }
  const stale = await holdUpdate();
  const fresh = page.waitForResponse((res) => res.url().endsWith("/timeline") && res.ok());
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await fresh;
  stale();
  await expect(page.getByText(/The itinerary is refreshing/)).toBeVisible();
  const removed = await holdUpdate();
  await other.getByRole("button", { name: "Remove offline copy" }).click();
  const confirm = other.getByRole("alertdialog", { name: "Remove this offline itinerary?" });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(otherDialog.getByText(/Last sync/)).toBeVisible();
  await other.getByRole("button", { name: "Remove offline copy" }).click();
  await confirm.getByRole("button", { name: "Remove copy" }).click();
  await expect(dialog.getByText(/Last sync/)).toHaveCount(0);
  removed();
  await expect(page.getByText(/Could not save\./)).toBeVisible();
  await page.getByLabel(/offline passphrase/i).fill(phrase);
  await page.getByRole("button", { name: "Save for offline" }).click();
  await expect(otherDialog.getByText(/Last sync/)).toBeVisible();
  await other.keyboard.press("Escape");
  await expect(otherDialog).toBeHidden();
  await logOutFromTrip(other);
  await expect(page).toHaveURL(/\/login$/);
  await context.setOffline(true);
  await page.goto("/");
  await expect(page.getByText("No saved trips on this device.")).toBeVisible();
});

test("a different session or expiry leaves no readable itinerary", async ({ page, context }, info) => {
  const phone = info.project.use.hasTouch;
  await context.setExtraHTTPHeaders({ "X-Real-IP": phone ? "198.51.100.239" : "198.51.100.240" });
  const phrase = crypto.randomUUID();
  await context.clock.setFixedTime(new Date("2030-06-01T14:59:00Z"));
  await saveTrip(page, phrase, "session");
  if (phone) {
    await context.clock.setFixedTime(new Date("2030-06-08T14:59:00Z"));
  } else {
    // Replace the HttpOnly session in the same browser without a logout.
    const login = await page.request.post("/api/auth/login", {
      data: { email: "today-member-offline-session-desktop@example.test", password: "testpass123!" },
    });
    expect(login.ok()).toBe(true);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
  }
  await context.setOffline(true);
  await page.goto("/");
  await expect(page.getByText("No saved trips on this device.")).toBeVisible();
});

test("terminal batches reject stale itinerary saves even without a matching copy", async ({ page }) => {
  await page.goto("/login");
  const result = await page.evaluate(async () => {
    const path = "/offline-store.js";
    const store: typeof import("../public/offline-store") = await import(path);
    const signal = new AbortController().signal;
    const phrase = crypto.randomUUID();
    const trips = new Set(["done", "cancelled"]);
    const initial = await store.readOffline();
    await store.forgetOffline(trips, "viewer");
    const stale = await store.saveOffline(initial, "viewer", "done", "member", phrase, {}, signal)
      .then(() => true, () => false);

    let state = await store.readOffline();
    for (const trip of ["done", "active", "cancelled"]) {
      state = await store.saveOffline(state, "viewer", trip, "member", phrase, { name: trip }, signal);
    }
    const other = await store.forgetOffline(trips, "another-viewer");
    await store.forgetOffline(trips, "viewer");
    const remaining = await store.unlockOffline(phrase);
    return { stale, unchanged: other.revision === state.revision, names: remaining.map((trip) => trip.name) };
  });
  expect(result).toEqual({ stale: false, unchanged: true, names: ["active"] });
});

test("terminal batches remove document bodies and reservations only for the affected trips", async ({ page }) => {
  await page.goto("/login");
  const result = await page.evaluate(async () => {
    const path = "/offline-document-store.js";
    const store: typeof import("../public/offline-document-store") = await import(path);
    const signal = new AbortController().signal;
    await store.bindDocuments("viewer");
    async function reserve(trip: string, id: string) {
      const item = { id, name: id, version: 1 };
      const encrypted = await store.encryptDocument("viewer", trip, "member", item,
        new Blob(["sample"], { type: "application/pdf" }), crypto.randomUUID());
      await store.reserveDocument(await store.documentIndex(), encrypted.copy, signal);
      const check = await store.beginDocumentCheck(trip, "viewer", false);
      if (!check) throw new Error("Missing document check.");
      await store.reconcileDocuments(trip, "viewer", {
        membership_id: "member", terminal: false, documents: [item],
      }, check);
      return encrypted;
    }
    await store.commitDocument(await reserve("done", "removed"), signal);
    await store.commitDocument(await reserve("active", "retained"), signal);
    const cancelled = await reserve("cancelled", "stale");
    const active = await reserve("ongoing", "new");
    const trips = new Set(["done", "cancelled"]);
    await store.removeDocuments(trips, undefined, "another-viewer");
    const before = await store.documentIndex();
    await store.removeDocuments(trips, undefined, "viewer");
    const stale = await store.commitDocument(cancelled, signal).then(() => true, () => false);
    await store.commitDocument(active, signal);
    const after = await store.documentIndex();
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const open = indexedDB.open(store.database);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const read = open.result.transaction("files").objectStore("files").getAllKeys();
        open.result.close();
        read.onsuccess = () => resolve(read.result);
        read.onerror = () => reject(read.error);
      };
    });
    return {
      before: [before.copies.length, before.pending.length], stale, keys,
      copies: after.copies.map((copy) => copy.id), pending: after.pending.length,
    };
  });
  expect(result).toEqual({
    before: [2, 2], stale: false, keys: ["index", "new", "retained"], copies: ["retained", "new"], pending: 0,
  });
});
