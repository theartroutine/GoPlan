import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Locator } from "@playwright/test";

// Headless Shell always denies notification permission, even with a CDP override.
test.use({ channel: "chromium" });

test("opt in on this browser, receive a private background alert and open the signed-in inbox", async ({
  page, context, baseURL,
}, info) => {
  if (!baseURL) throw new Error("Missing isolated web origin");
  const touch = info.project.use.hasTouch;
  const activate = (target: Locator) => touch ? target.tap() : target.press("Enter");
  await context.setExtraHTTPHeaders({ "X-Real-IP": touch ? "192.0.2.226" : "192.0.2.225" });
  await context.grantPermissions(["notifications"], { origin: baseURL });
  // Replace only the vendor registration. No real PushManager subscription leaves this profile.
  await context.addInitScript((fixture) => {
    const subscription = {
      toJSON: () => fixture,
      async unsubscribe() {
        localStorage.removeItem("test-opt-in");
        return true;
      },
    };
    PushManager.prototype.subscribe = async function (options) {
      if (!options?.userVisibleOnly || !options.applicationServerKey) throw new Error();
      localStorage.setItem("test-opt-in", "yes");
      return Object.assign(Object.create(PushSubscription.prototype), subscription);
    };
    PushManager.prototype.getSubscription = async () => localStorage.getItem("test-opt-in")
      ? Object.assign(Object.create(PushSubscription.prototype), subscription) : null;
  }, {
    endpoint: "https://fcm.googleapis.com/fcm/send/" + randomBytes(48).toString("base64url"),
    keys: {
      auth: randomBytes(16).toString("base64url"),
      p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
    },
  });

  const cdp = await context.newCDPSession(page);
  let registrationId = "";
  cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
    for (const registration of registrations) {
      if (registration.scopeURL === baseURL + "/") registrationId = registration.registrationId;
    }
  });
  await cdp.send("ServiceWorker.enable");
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`push-${info.project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(page.getByRole("button", { name: "Sign in", exact: true }));
  await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  const list = page.waitForResponse(r => r.url().endsWith("/api/notifications"));
  await activate(page.getByRole("button", { name: "Notifications", exact: true }));
  const event = (await (await list).json()).results[0].id;
  const pushPath = "**/api/notifications/push";
  await page.route(pushPath, route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto("/settings");
  await expect(page.getByText(/Couldn’t update notifications/)).toBeVisible();
  await activate(page.getByRole("button", { name: "Try again", exact: true }));
  const enable = page.getByRole("button", { name: "Turn on", exact: true });
  const disable = page.getByRole("button", { name: "Turn off", exact: true });
  await expect(enable).toBeVisible();
  await context.clearPermissions();
  await context.grantPermissions([], { origin: baseURL });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText(/Notifications are blocked/)).toBeVisible();
  await context.grantPermissions(["notifications"], { origin: baseURL });
  await activate(page.getByRole("button", { name: "Check again", exact: true }));
  await expect(enable).toBeVisible();
  await page.evaluate(() => document.documentElement.requestFullscreen());
  const registered = page.waitForResponse(r => r.url().endsWith("/api/notifications/push")
    && r.request().method() === "POST");
  await activate(enable);
  const response = await registered;
  expect(response.status()).toBe(200);
  const device = (await response.json()).device_id;
  await expect(disable).toBeVisible();
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  // Leave no GoPlan page open. Deliver through Chromium's own PushEvent path.
  const foreground = await context.newPage();
  const bridge = await context.newCDPSession(foreground);
  await bridge.send("ServiceWorker.enable");
  await page.close();
  const worker = context.serviceWorkers().find(w => new URL(w.url()).pathname === "/sw.js");
  if (!worker) throw new Error("Missing root worker");
  // Delivery resolves before the worker has handled the event, and Chromium drops an alert
  // that is read while it is being shown. Queue behind the lock the push handler holds.
  const push = async (recipient = device, id = event) => {
    await worker.evaluate(`self.handled = new Promise((resolve) => self.addEventListener("push",
      () => resolve(navigator.locks.request("goplan-push", () => {})), { once: true })); undefined`);
    await bridge.send("ServiceWorker.deliverPushMessage", {
      registrationId, origin: baseURL, data: JSON.stringify({ device: recipient, event: id, url: "https://example.invalid/" }),
    });
    await worker.evaluate("self.handled");
  };
  const alerts = () => worker.evaluate(`(async () =>
    (await self.registration.getNotifications()).map(n => [n.title, n.body]))()`);
  await push();
  expect(await alerts()).toEqual([["GoPlan", "Open GoPlan to see your latest update."]]);
  // Headless Chromium has no OS notification center. Supply a NotificationEvent
  // and capture the openWindow boundary, then navigate with a fresh browser page.
  const target = await worker.evaluate(`(async () => {
    const [notification] = await self.registration.getNotifications();
    const event = new NotificationEvent("notificationclick", { notification });
    let pending, target;
    event.waitUntil = promise => { pending = promise; };
    self.clients.openWindow = async url => { target = url; };
    self.dispatchEvent(event);
    await pending;
    return target;
  })()`);
  expect(target).toBe(baseURL + "/#notifications");
  const authorization = foreground.waitForResponse(r => r.url().endsWith("/api/notifications/push/open"));
  await foreground.goto(String(target));
  expect((await authorization).status()).toBe(200);
  await expect(foreground.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await expect(foreground.getByRole("dialog", { name: "Notifications" }).getByText("Private getaway", { exact: true })).toBeVisible();
  await push();
  expect(await alerts()).toEqual([]);
  await foreground.goto("/settings");
  const off = foreground.getByRole("button", { name: "Turn off", exact: true });
  const on = foreground.getByRole("button", { name: "Turn on", exact: true });
  await expect(off).toBeVisible();
  await context.setOffline(true);
  await expect(off).toBeVisible();
  await context.setOffline(false);
  await foreground.reload();
  await expect(off).toBeVisible();
  const removal = foreground.waitForResponse(r => r.url().endsWith("/api/notifications/push")
    && r.request().method() === "DELETE");
  await activate(off);
  expect((await removal).status()).toBe(204);
  await expect(on).toBeVisible();
  const renewed = foreground.waitForResponse(r => r.url().endsWith("/api/notifications/push")
    && r.request().method() === "POST");
  await activate(on);
  const current = (await (await renewed).json()).device_id;
  expect(current !== device).toBe(true);
  await expect(off).toBeVisible();
  if (touch) await foreground.getByRole("button", { name: "Open sidebar" }).tap();
  await activate(foreground.getByRole("button", { name: "Log out" }));
  await expect(foreground).toHaveURL(/\/login$/);
  expect(await foreground.evaluate(() => localStorage.getItem("test-opt-in"))).toBeNull();
  await push(current, randomUUID());
  expect(await alerts()).toEqual([]);
});
