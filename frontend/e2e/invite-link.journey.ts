import { expect, test, type Locator, type Page } from "@playwright/test";
import jsQR from "jsqr";

import { openTripSection } from "./responsive";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function signIn(page: Page, account: string) {
  await page.getByLabel("Email", { exact: true }).fill(`${account}-${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
}

async function scan(page: Page) {
  const qr = page.getByRole("img", { name: "Scan to open the trip invitation" });
  await expect(qr).toBeInViewport({ ratio: 1 });
  const pixels = await qr.evaluate(async (svg) => {
    const image = new Image();
    image.src = "data:image/svg+xml," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 220;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0, 220, 220);
    return Array.from(ctx.getImageData(0, 0, 220, 220).data);
  });
  const decoded = jsQR(Uint8ClampedArray.from(pixels), 220, 220);
  if (!decoded) throw new Error("QR code could not be decoded");
  const value = await page.getByLabel("Invitation link").inputValue();
  expect(decoded.data === value).toBe(true);
  const url = new URL(value);
  expect(url.origin).toBe(new URL(page.url()).origin);
  expect(url.pathname + url.search).toBe("/join");
  return decoded.data;
}

test("non-friends review a private invitation, defer, join and handle revocation", async ({ page, browser }) => {
  // Each simulated device keeps its own IP-based refresh budget across reloads.
  const device = test.info().project.use.hasTouch ? 20 : 10;
  await page.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${device}` });
  await page.goto("/login");
  await signIn(page, "host");
  const heading = page.getByRole("heading", { name: "Island weekend", exact: true });
  await page.getByRole("link").filter({ has: heading }).click();
  await openTripSection(page, "Members");
  const open = button(page, "Invite by link");
  await activate(open);
  await expect(page.getByText(/previous link expired/)).toBeVisible();
  await activate(button(page, "Create link"));
  await expect(page.getByText(/^Expires /)).toBeVisible();
  const original = await scan(page);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await activate(button(page, "Copy link"));
  await expect(page.getByText("Copy the selected link manually.")).toBeVisible();
  await expect(page.getByLabel("Invitation link")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await activate(open);
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await scan(page) === original).toBe(true);

  const visitor = await browser.newPage({ extraHTTPHeaders: { "X-Real-IP": `192.0.2.${device + 1}` } });
  let leaked = false;
  let confirmations = 0;
  visitor.on("request", request => {
    const fragment = new URL(original).hash.slice(1);
    if ((request.url() + request.headers().referer).includes(fragment)) leaked = true;
    if (request.url().endsWith("/api/invitations/link") && request.postDataJSON()?.action === "accept") confirmations++;
  });
  // Route before the visit. A route added while the new service worker takes over the
  // page can miss its requests.
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let previews = 0;
  await visitor.route("**/api/invitations/link", async route => {
    if (++previews > 1) return route.continue();
    await pending;
    await route.fulfill({ status: 503, json: {} });
  });
  await visitor.goto(original);
  await expect(visitor.getByRole("link", { name: "Create an account" })).toHaveAttribute("target", "_blank");
  expect(new URL(visitor.url()).hash === "").toBe(true);
  await expect(visitor.getByText("Island weekend")).toHaveCount(0);
  await signIn(visitor, "visitor");
  await expect(visitor.getByText("Checking invitation…")).toBeVisible();
  release();
  await activate(button(visitor, "Retry"));
  await expect(visitor.getByRole("heading", { name: "Island weekend" })).toBeVisible();
  expect(await visitor.evaluate(value => JSON.stringify([sessionStorage, localStorage, history.state]).includes(value),
    new URL(original).hash.slice(1))).toBe(false);
  await activate(button(visitor, "Not now"));
  await expect(visitor.getByRole("heading", { name: "My Trips" })).toBeVisible();
  expect(confirmations).toBe(0);
  await visitor.goto(original);
  await activate(button(visitor, "Join trip"));
  await expect(visitor.getByText("2 members in this trip")).toBeVisible();
  await expect(button(visitor, "Invite by link")).toHaveCount(0);
  expect(confirmations).toBe(1);
  await visitor.goto(original);
  await expect(visitor.getByText(/already a member/)).toBeVisible();
  expect(leaked).toBe(false);

  await activate(button(page, "Replace link"));
  await activate(button(page, "Confirm replacement"));
  await expect(page.getByText("New link ready.")).toBeVisible();
  await visitor.goto(original);
  await expect(visitor.getByText(/invitation is unavailable/)).toBeVisible();
  const replacement = await scan(page);
  expect(replacement !== original).toBe(true);
  const newcomer = await browser.newPage({ extraHTTPHeaders: { "X-Real-IP": `192.0.2.${device + 2}` } });
  await newcomer.goto(replacement);
  await signIn(newcomer, "new");
  await newcomer.getByLabel("First name").fill("Ari");
  await newcomer.getByLabel("Last name").fill("Lake");
  await newcomer.getByLabel("Username", { exact: true }).fill("arilake");
  if (test.info().project.use.hasTouch) {
    // Lose the response only after the real setup request has committed.
    await newcomer.route("**/api/auth/profile/setup", async route => {
      const saved = await route.fetch();
      expect(saved.ok()).toBe(true);
      await route.abort();
    }, { times: 1 });
    await activate(button(newcomer, "Complete setup"));
    await expect(newcomer.getByText("Unexpected network error.")).toBeVisible();
  }
  await activate(button(newcomer, "Complete setup"));
  await expect(button(newcomer, "Join trip")).toBeVisible();
  await activate(button(page, "Revoke link"));
  await activate(button(page, "Confirm revocation"));
  await expect(page.getByText("Link revoked.")).toBeVisible();
  await activate(button(newcomer, "Join trip"));
  await expect(newcomer.getByText(/invitation is unavailable/)).toBeVisible();
  await page.reload();
  await expect(page.getByText("2 members in this trip")).toBeVisible();
});
