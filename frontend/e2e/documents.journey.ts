import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import jsQR from "jsqr";
import { QRCodeSVG } from "qrcode.react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const ticket = "Synthetic ferry ticket 051";
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const vault = (page: Page) => button(page, /^Documents/);
const preview = (page: Page) => page.getByRole("img", { name: "Preview of pass.png" });

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function signIn(page: Page, role: "guest" | "lead", group = "") {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`vault-${role}-${group}${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  const heading = page.getByRole("heading", { name: "Bay crossing", exact: true });
  await activate(page.getByRole("link").filter({ has: heading }));
  await activate(page.getByRole("link", { name: "Overview", exact: true }));
}

async function scan(page: Page, src: string) {
  const result = await page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 320;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0, 320, 320);
    return { pixels: Array.from(ctx.getImageData(0, 0, 320, 320).data), png: canvas.toDataURL() };
  }, src);
  expect(jsQR(Uint8ClampedArray.from(result.pixels), 320, 320)?.data).toBe(ticket);
  return Buffer.from(result.png.split(",")[1], "base64");
}

test("private check-in documents preserve originals and revoke access", async ({ page, browser }, info) => {
  const ip = info.project.use.hasTouch ? 214 : 216;
  await page.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${ip}` });
  const captain = await browser.newPage({ extraHTTPHeaders: { "X-Real-IP": `192.0.2.${ip + 1}` } });
  await signIn(page, "guest");
  await signIn(captain, "lead");
  const png = await ticketImage(page);
  const failed = "**/documents";
  await page.route(failed, (route) => route.fulfill({ status: 503, json: {} }));
  await activate(vault(page));
  await expect(button(page, "Retry")).toBeVisible();
  await page.unroute(failed);
  await activate(button(page, "Retry"));
  const input = page.getByLabel("Add a private file");
  await input.setInputFiles({ name: "fake.png", mimeType: "image/png", buffer: Buffer.from("wrong") });
  await activate(button(page, "Upload fake.png"));
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("readable");
  await page.getByLabel("Activity", { exact: true }).selectOption({ index: 1 });
  await input.setInputFiles({ name: "pass.png", mimeType: "image/png", buffer: png });
  await activate(button(page, "Upload pass.png"));
  const card = page.getByRole("article", { name: "pass.png" });
  await expect(card).toContainText(/Only you.*Ferry check-in/);
  await activate(vault(captain));
  await expect(captain.getByText("No documents yet.")).toBeVisible();
  await activate(button(page, "Share"));
  await activate(button(page, "Share with trip"));
  await expect(button(captain, "Preview")).toBeVisible();
  await expect(button(captain, "Remove")).toHaveCount(0);
  const file = captain.waitForResponse(/\/original$/);
  await activate(button(captain, "Preview"));
  const response = await file;
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect((await response.body()).equals(png)).toBe(true);
  await expect(preview(captain)).toBeVisible();
  await scan(captain, (await preview(captain).getAttribute("src"))!);
  await saveOffline(captain);
  await activate(button(page, "Stop sharing"));
  await activate(button(page, "Make private"));
  await expect(captain.getByText("No documents yet.")).toBeVisible();
  await expect(preview(captain)).toHaveCount(0);
  await expect.poll(() => savedCount(captain)).toBe(0);
  expect((await captain.request.get(response.url())).status()).toBe(404);
  await page.keyboard.press("Escape");
  await activate(page.getByRole("link", { name: "Timeline", exact: true }));
  await expect(page.getByRole("heading", { name: "Timeline", exact: true })).toBeVisible();
  await activate(vault(page));
  await page.getByLabel("Activity", { exact: true }).selectOption({ index: 1 });
  await expect(card).toBeVisible();
  await activate(button(page, "Preview"));
  await expect(preview(page)).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Trip documents" });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await activate(button(page, "Remove"));
  await activate(button(page, "Remove permanently"));
  await expect(page.getByText("No documents for this activity.")).toBeVisible();
  const pdf = join(tmpdir(), "voucher.pdf");
  await input.setInputFiles(pdf);
  await activate(button(page, "Upload voucher.pdf"));
  await expect(page.getByText(/trusted reader/)).toBeVisible();
  await expect(button(page, "Preview")).toHaveCount(0);
  const saved = page.waitForEvent("download");
  const stream = page.waitForResponse(/\/original$/);
  await activate(button(page, "Download"));
  const download = await saved;
  expect(download.suggestedFilename()).toBe("voucher.pdf");
  expect((await readFile(await download.path())).equals(await readFile(pdf))).toBe(true);
  const url = (await stream).url();
  await page.keyboard.press("Escape");
  if (info.project.use.hasTouch) await activate(button(page, "Open sidebar"));
  await activate(button(page, "Log out"));
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get(url)).status()).toBe(401);
  await signIn(page, "lead");
  await activate(vault(page));
  await expect(page.getByText("No documents yet.")).toBeVisible();
  expect((await page.request.get(url)).status()).toBe(404);
  await captain.close();
});

async function ticketImage(page: Page) {
  const svg = renderToStaticMarkup(createElement(QRCodeSVG, { value: ticket, size: 320, marginSize: 4, xmlns: "http://www.w3.org/2000/svg" }));
  return scan(page, "data:image/svg+xml," + encodeURIComponent(svg));
}

const phrase = crypto.randomUUID();

async function saveOffline(page: Page, update = false) {
  await activate(button(page, update ? "Update offline copy" : "Save for offline"));
  await page.getByRole("dialog").getByLabel("Offline passphrase").fill(phrase);
  await activate(button(page, "Encrypt and save"));
  await expect(page.getByText(/Saved on this device/)).toBeVisible();
  await expect(button(page, "Update offline copy")).toBeVisible();
}

async function savedCount(page: Page) {
  return page.evaluate(async () => {
    const open = indexedDB.open("goplan-offline-documents");
    return new Promise<number>((resolve, reject) => {
      open.onerror = () => reject();
      open.onsuccess = () => {
        const read = open.result.transaction("files").objectStore("files").get("index");
        read.onsuccess = () => resolve(read.result?.copies.length ?? 0);
        open.result.close();
      };
    });
  });
}

async function launchOffline(page: Page) {
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  expect(await page.evaluate(async () => {
    for (const key of await caches.keys()) {
      const requests = await (await caches.open(key)).keys();
      if (requests.some((request) => new URL(request.url).pathname.startsWith("/api/"))) return false;
    }
    return true;
  })).toBe(true);
  const context = page.context();
  await page.close();
  await context.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  await context.setOffline(true);
  const reader = await context.newPage();
  await reader.goto("/");
  await expect(reader.getByText(/pass.png|voucher.pdf/)).toHaveCount(0);
  await expect(reader.locator("#offline-documents").getByLabel("Offline passphrase")).toBeVisible();
  expect(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  return reader;
}

async function unlock(reader: Page, passphrase = phrase) {
  await reader.locator("#offline-documents").getByLabel("Offline passphrase").fill(passphrase);
  await activate(button(reader, "Unlock document"));
}

test("offline QR survives interrupted updates and is revoked on reconnect", async ({ page, browser }, info) => {
  const ip = info.project.use.hasTouch ? 225 : 227;
  await page.context().setExtraHTTPHeaders({ "X-Real-IP": `198.51.100.${ip}` });
  const captain = await browser.newPage({ extraHTTPHeaders: { "X-Real-IP": `198.51.100.${ip + 1}` } });
  await signIn(page, "guest", "qr-");
  await signIn(captain, "lead", "qr-");
  await activate(vault(captain));
  await activate(vault(page));
  await page.getByLabel("Add a private file").setInputFiles({
    name: "pass.png", mimeType: "image/png", buffer: await ticketImage(page),
  });
  await activate(button(page, "Upload pass.png"));
  // A disconnected reader can only learn about an unshare on reconnect.
  await activate(button(page, "Share"));
  await activate(button(page, "Share with trip"));
  await saveOffline(captain);
  await captain.context().setOffline(true);
  await captain.goto("/");
  await unlock(captain);
  await expect(preview(captain)).toBeVisible();
  await activate(button(page, "Stop sharing"));
  await activate(button(page, "Make private"));
  await expect(button(page, "Share")).toBeVisible();
  await captain.context().setOffline(false);
  await expect(preview(captain)).toHaveCount(0);
  await expect(captain.getByRole("heading", { name: "My Trips" })).toBeVisible();
  await expect.poll(() => savedCount(captain)).toBe(0);
  await captain.close();
  await saveOffline(page);
  await saveOffline(page, true);
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  await page.route("**/original", async (route) => {
    started.resolve();
    await held.promise;
    await route.abort();
  }, { times: 1 });
  await activate(button(page, "Update offline copy"));
  await page.getByRole("dialog").getByLabel("Offline passphrase").fill(phrase);
  await activate(button(page, "Encrypt and save"));
  await started.promise;
  await activate(button(page, "Cancel"));
  held.resolve();
  await expect(button(page, "Update offline copy")).toBeVisible();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    let staged = false;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === "files" && key !== "index") staged = true;
      if (staged && key === "index" && this.name === "files") {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("Full", "QuotaExceededError");
      }
      return put.call(this, value, key);
    };
  });
  await activate(button(page, "Update offline copy"));
  await page.getByRole("dialog").getByLabel("Offline passphrase").fill("replacement test phrase");
  await activate(button(page, "Encrypt and save"));
  await expect(page.getByText(/Could not save/)).toBeVisible();
  page = await launchOffline(page);
  await unlock(page, "incorrect phrase");
  await expect(page.getByText(/Could not unlock/)).toBeVisible();
  await unlock(page);
  await expect(preview(page)).toBeVisible();
  await scan(page, (await preview(page).getAttribute("src"))!);
  await activate(button(page, "Lock documents"));
  await expect(preview(page)).toHaveCount(0);
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("goplan-offline-documents");
    open.onsuccess = () => {
      const tx = open.result.transaction("files", "readwrite");
      open.result.close();
      const store = tx.objectStore("files");
      const index = store.get("index");
      index.onsuccess = () => {
        const id = index.result.copies[0].id;
        const read = store.get(id);
        read.onsuccess = () => {
          new Uint8Array(read.result.ciphertext)[0] ^= 1;
          store.put(read.result, id);
        };
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject();
    };
  }));
  await unlock(page);
  await expect(page.getByText(/Could not unlock/)).toBeVisible();
  await expect(preview(page)).toHaveCount(0);
  page.once("dialog", (dialog) => dialog.accept());
  await activate(button(page, "Remove offline copy"));
  await expect(page.getByText(/No offline documents/)).toBeVisible();
});

test("offline PDF downloads stay byte-exact and logout removes the copy", async ({ page }, info) => {
  await page.context().setExtraHTTPHeaders({ "X-Real-IP": info.project.use.hasTouch ? "198.51.100.229" : "198.51.100.230" });
  await signIn(page, "guest", "pdf-");
  const overview = page.url();
  await activate(vault(page));
  const pdf = join(tmpdir(), "voucher.pdf");
  await page.getByLabel("Add a private file").setInputFiles(pdf);
  await activate(button(page, "Upload voucher.pdf"));
  await saveOffline(page);
  page = await launchOffline(page);
  await unlock(page);
  const downloaded = page.waitForEvent("download");
  await activate(button(page, "Download PDF"));
  expect((await readFile(await (await downloaded).path())).equals(await readFile(pdf))).toBe(true);
  await expect(page.locator("embed,iframe,object")).toHaveCount(0);
  await page.context().setOffline(false);
  await expect(button(page, "Download PDF")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
  await page.goto(overview);
  await activate(vault(page));
  await expect(button(page, "Update offline copy")).toBeVisible();
  await page.keyboard.press("Escape");
  if (info.project.use.hasTouch) await activate(button(page, "Open sidebar"));
  await activate(button(page, "Log out"));
  await expect(page).toHaveURL(/\/login$/);
  await expect.poll(() => savedCount(page)).toBe(0);
  await signIn(page, "lead", "pdf-");
  await activate(vault(page));
  await expect(page.getByText("No documents yet.")).toBeVisible();
  await expect.poll(() => savedCount(page)).toBe(0);
});

test("concurrent document saves and late access checks stay scoped to their own copies", async ({ page }) => {
  await page.goto("/login");
  const result = await page.evaluate(async () => {
    const path = "/offline-document-store.js";
    const store: typeof import("../public/offline-document-store") = await import(path);
    const signal = new AbortController().signal;
    await store.bindDocuments("viewer");
    const snapshot = await store.documentIndex();
    const reserve = async (id: string) => {
      const encrypted = await store.encryptDocument("viewer", "trip", "member", { id, name: id, version: 1 },
        new Blob(["sample"], { type: "application/pdf" }), crypto.randomUUID());
      await store.reserveDocument(snapshot, encrypted.copy, signal);
      return encrypted;
    };
    async function start(lock = false) {
      const check = await store.beginDocumentCheck("trip", "viewer", lock);
      if (!check) throw new Error("Missing document check.");
      return check;
    }
    const first = await reserve("first");
    const second = await reserve("second");
    const vault = { membership_id: "member", terminal: false,
      documents: ["first", "second", "pending"].map((id) => ({ id, version: 1 })) };
    await store.reconcileDocuments("trip", "viewer", vault, await start());
    await store.commitDocument(first, signal);
    await store.commitDocument(second, signal);
    const pending = await reserve("pending");
    const old = await start();
    const denial = await start(true);
    await store.reconcileDocuments("trip", "viewer", vault, old);
    const locked = (await store.documentIndex()).copies.filter((copy) => copy.locked).length;
    await start(); // A newer ordinary request starts but never returns.
    await store.reconcileDocuments("trip", "viewer", null, denial);
    await store.reconcileDocuments("trip", "viewer", vault, old);
    const committed = await store.commitDocument(pending, signal).then(() => true, () => false);
    return { locked, committed, remaining: (await store.documentIndex()).copies.length };
  });
  expect(result).toEqual({ locked: 2, committed: false, remaining: 0 });
});
