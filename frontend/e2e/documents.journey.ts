import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import jsQR from "jsqr";
import { QRCodeSVG } from "qrcode.react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { logOutFromTrip, openTripSection, timelineLink } from "./responsive";

const ticket = "Synthetic ferry ticket 051";
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const preview = (page: Page) => page.getByRole("img", { name: "Preview of pass.png" });

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function manage(page: Page, action: "Share" | "Stop sharing" | "Remove") {
  await activate(button(page, "Manage pass.png"));
  await activate(page.getByRole("menuitem", { name: action, exact: true }));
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
  const failed = "**/api/trips/*/documents";
  await page.route(failed, (route) => route.fulfill({ status: 503, json: {} }));
  await openTripSection(page, "Documents");
  await expect(button(page, "Retry")).toBeVisible();
  await page.unroute(failed);
  await activate(button(page, "Retry"));
  const input = page.getByLabel("Add a private file");
  const chooser = page.waitForEvent("filechooser");
  await activate(button(page, "Add file"));
  await (await chooser).setFiles({ name: "fake.png", mimeType: "image/png", buffer: Buffer.from("wrong") });
  await activate(button(page, "Upload fake.png"));
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("readable");
  await activate(button(page, "Link to activity"));
  await activate(page.getByRole("menuitemradio", { name: /Ferry check-in/ }));
  await input.setInputFiles({ name: "pass.png", mimeType: "image/png", buffer: png });
  await activate(button(page, "Upload pass.png"));
  const card = page.getByRole("article", { name: "pass.png" });
  await expect(card).toContainText(/Only you.*Ferry check-in/);
  await openTripSection(captain, "Documents");
  await expect(captain.getByText("No documents yet.")).toBeVisible();
  await manage(page, "Share");
  await activate(button(page, "Share with trip"));
  await expect(button(captain, "Preview")).toBeVisible();
  await expect(button(captain, "Manage pass.png")).toHaveCount(0);
  await expect(button(captain, "Remove")).toHaveCount(0);
  const file = captain.waitForResponse(/\/original$/);
  await activate(button(captain, "Preview"));
  const response = await file;
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect((await response.body()).equals(png)).toBe(true);
  await expect(preview(captain)).toBeVisible();
  await scan(captain, (await preview(captain).getAttribute("src"))!);
  await activate(button(captain, "Close dialog"));
  await saveOffline(captain);
  await activate(button(captain, "Preview"));
  await expect(preview(captain)).toBeVisible();
  await manage(page, "Stop sharing");
  await activate(button(page, "Make private"));
  await expect(captain.getByText("No documents yet.")).toBeVisible();
  await expect(preview(captain)).toHaveCount(0);
  await expect.poll(() => savedCount(captain)).toBe(0);
  expect((await captain.request.get(response.url())).status()).toBe(404);
  await activate(timelineLink(page));
  await expect(page.getByRole("heading", { name: "Timeline", level: 1, exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByRole("button", { name: /^Documents/ })).toHaveCount(0);
  await openTripSection(page, "Documents");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Documents", level: 1 })).toBeVisible();
  const search = main.getByRole("textbox", { name: "Search documents" });
  await search.fill("missing");
  await expect(main.getByText("No matching files.")).toBeVisible();
  await expect(card).toBeHidden();
  await search.fill("PASS");
  await expect(card).toBeVisible();
  await activate(button(page, "Clear search"));
  await activate(button(page, "Filter by activity"));
  await activate(page.getByRole("menuitemradio", { name: /Ferry check-in/ }));
  await expect(card).toBeVisible();
  await activate(button(page, "Preview"));
  await expect(preview(page)).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Trip documents" })).toHaveCount(0);
  expect(await page.getByRole("dialog", { name: "pass.png" }).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const imageDownload = page.waitForEvent("download");
  await activate(button(page, "Download original"));
  expect((await readFile(await (await imageDownload).path())).equals(png)).toBe(true);
  await expect(preview(page)).toBeHidden();
  expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await manage(page, "Remove");
  await activate(button(page, "Remove permanently"));
  await expect(page.getByText("No documents for this activity.")).toBeVisible();
  const pdf = join(tmpdir(), "voucher.pdf");
  await input.setInputFiles(pdf);
  await activate(button(page, "Upload voucher.pdf"));
  await expect(button(page, "Download PDF")).toHaveAttribute("title", /trusted reader/);
  await expect(button(page, "Preview")).toHaveCount(0);
  const saved = page.waitForEvent("download");
  const stream = page.waitForResponse(/\/original$/);
  await activate(button(page, "Download PDF"));
  const download = await saved;
  expect(download.suggestedFilename()).toBe("voucher.pdf");
  expect((await readFile(await download.path())).equals(await readFile(pdf))).toBe(true);
  const url = (await stream).url();
  await logOutFromTrip(page);
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get(url)).status()).toBe(401);
  await signIn(page, "lead");
  await openTripSection(page, "Documents");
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
  await expect(button(page, "Update offline copy")).toHaveText("Saved");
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

async function unlock(reader: Page, passphrase: string = phrase) {
  await reader.locator("#offline-documents").getByLabel("Offline passphrase").fill(passphrase);
  await activate(button(reader, "Unlock document"));
}

test("offline QR survives interrupted updates and is revoked on reconnect", async ({ page, browser }, info) => {
  const ip = info.project.use.hasTouch ? 225 : 227;
  await page.context().setExtraHTTPHeaders({ "X-Real-IP": `198.51.100.${ip}` });
  const captain = await browser.newPage({ extraHTTPHeaders: { "X-Real-IP": `198.51.100.${ip + 1}` } });
  await signIn(page, "guest", "qr-");
  await signIn(captain, "lead", "qr-");
  await openTripSection(captain, "Documents");
  await openTripSection(page, "Documents");
  const pass = { name: "pass.png", mimeType: "image/png", buffer: await ticketImage(page) };
  const dialog = page.getByRole("dialog", { name: "Upload file" });
  const visibility = (name: string) => dialog.getByRole("radio", { name: new RegExp(name) });
  const shareOnUpload = async () => {
    if (info.project.use.hasTouch) await dialog.getByText("Share with trip", { exact: true }).tap();
    else {
      await visibility("Only you").focus();
      await page.keyboard.press("ArrowRight");
    }
    await expect(visibility("Share with trip")).toBeChecked();
    await expect(dialog).toContainText(/people who join later.*cannot recall copies already downloaded/);
  };
  await page.getByLabel("Add a private file").setInputFiles(pass);
  await expect(visibility("Only you")).toBeChecked();
  await shareOnUpload();
  await activate(button(page, "Cancel"));
  await expect(dialog).toHaveCount(0);
  // Reopening with the same file starts private again.
  await page.getByLabel("Add a private file").setInputFiles(pass);
  await expect(visibility("Only you")).toBeChecked();
  await expect(button(page, "Upload pass.png")).toBeVisible();
  await shareOnUpload();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const sent = page.waitForResponse((response) => response.request().method() === "POST" && /\/documents$/.test(response.url()));
  await activate(button(page, "Upload and share pass.png"));
  // Django echoes the stored state, so this proves the multipart opt-in crossed the BFF.
  expect(await (await sent).json()).toMatchObject({ name: "pass.png", shared: true, is_owner: true });
  await expect(page.getByRole("article", { name: "pass.png" })).toContainText("Shared by you");
  // A disconnected reader can only learn about an unshare on reconnect.
  await expect(button(captain, "Save for offline")).toBeVisible();
  await saveOffline(captain);
  await captain.context().setOffline(true);
  await captain.goto("/");
  await unlock(captain);
  await expect(preview(captain)).toBeVisible();
  await manage(page, "Stop sharing");
  await activate(button(page, "Make private"));
  await expect(page.getByRole("article", { name: "pass.png" })).toContainText("Only you");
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
  await expect(page.getByRole("heading", { name: "Offline documents" })).toBeFocused();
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
  await openTripSection(page, "Documents");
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
  await openTripSection(page, "Documents");
  await activate(button(page, "Update offline copy"));
  await activate(button(page, "Remove offline copy"));
  const confirm = page.getByRole("alertdialog", { name: "Remove this offline document?" });
  await activate(confirm.getByRole("button", { name: "Cancel" }));
  await expect.poll(() => savedCount(page)).toBe(1);
  await activate(button(page, "Remove offline copy"));
  await activate(confirm.getByRole("button", { name: "Remove copy" }));
  await expect.poll(() => savedCount(page)).toBe(0);
  await expect(button(page, "Download PDF")).toBeVisible();
  await saveOffline(page);
  await logOutFromTrip(page);
  await expect(page).toHaveURL(/\/login$/);
  await expect.poll(() => savedCount(page)).toBe(0);
  await signIn(page, "lead", "pdf-");
  await openTripSection(page, "Documents");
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
