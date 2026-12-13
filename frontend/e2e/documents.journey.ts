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

async function signIn(page: Page, role: "guest" | "lead") {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`vault-${role}-${test.info().project.name}@example.test`);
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
  const svg = renderToStaticMarkup(createElement(QRCodeSVG, { value: ticket, size: 320, marginSize: 4, xmlns: "http://www.w3.org/2000/svg" }));
  const png = await scan(page, "data:image/svg+xml," + encodeURIComponent(svg));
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
  await activate(button(page, "Stop sharing"));
  await activate(button(page, "Make private"));
  await expect(captain.getByText("No documents yet.")).toBeVisible();
  await expect(preview(captain)).toHaveCount(0);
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
