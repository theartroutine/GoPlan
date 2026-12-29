import { readFile } from "node:fs/promises";
import { expect, test, type Locator } from "@playwright/test";

import { openTripSection } from "./responsive";

test("review camera photos and retry after a lost upload response", async ({ page }, info) => {
  const touch = info.project.use.hasTouch;
  const activate = (target: Locator) => touch ? target.tap() : target.press("Enter");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name: "Review photos" });
  const gallery = page.getByAltText("Photo uploaded by Sam Bay");
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/photos")) posts++;
  });
  await page.setExtraHTTPHeaders({ "X-Real-IP": touch ? "192.0.2.178" : "192.0.2.179" });
  const entry = await page.goto("/login");
  expect(entry?.headers()["permissions-policy"]).toContain("camera=()");
  await page.getByLabel("Email", { exact: true }).fill(`taxi3-${info.project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button("Sign in"));
  const trip = page.getByRole("heading", { name: "Taxi weekend", exact: true });
  await activate(page.getByRole("link").filter({ has: trip }));
  await expect(page).toHaveURL(/\/trips\/[^/]+\/overview$/);
  await expect(page.getByRole("link", { name: "Overview", exact: true })).toHaveAttribute("aria-current", "page");
  await openTripSection(page, "Photos");
  await expect(button("Take photo")).toBeVisible();

  async function choose(name: string, files: string[] | { name: string; mimeType: string; buffer: Buffer }) {
    const pending = page.waitForEvent("filechooser");
    await activate(button(name));
    const picker = await pending;
    const library = name === "Upload photos" || name === "Add more";
    expect(picker.isMultiple()).toBe(library);
    expect(await picker.element().getAttribute("capture")).toBe(library ? null : "environment");
    await picker.setFiles(files);
  }

  await choose("Take photo", []);
  await expect(dialog).toHaveCount(0);
  await choose("Upload photos", ["../4.jpg", "../0.jpg"]);
  const retained = dialog.getByAltText("0.jpg");
  await expect(retained).toBeVisible();
  const preview = await retained.getAttribute("src");
  await activate(button("Remove 4.jpg"));
  await expect(button("Remove 4.jpg")).toHaveCount(0);
  await expect(button("Remove 0.jpg")).toBeFocused();
  expect(await retained.getAttribute("src")).toBe(preview);
  await choose("Take photo", ["../1.jpg"]);
  await expect(dialog.getByAltText("1.jpg")).toBeVisible();
  await choose("Retake 0.jpg", []);
  await choose("Retake 0.jpg", { name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from("bad") });
  await expect(dialog.getByRole("alert")).toContainText("Could not read");
  await expect(dialog.getByAltText("0.jpg")).toBeVisible();
  await choose("Retake 0.jpg", ["../2.jpg"]);
  await expect(dialog.getByAltText("2.jpg")).toBeVisible();
  await expect(dialog.getByAltText("0.jpg")).toHaveCount(0);
  await choose("Add more", Array.from({ length: 21 }, () => "../3.jpg"));
  await expect(dialog.getByRole("alert")).toContainText("20 photos");
  await choose("Add more", ["../1.jpg"]);
  await expect(dialog.getByRole("alert")).toContainText("already");
  await activate(button("Remove 1.jpg"));
  await choose("Add more", ["../1.jpg"]);
  const submit = button("Upload 2 photos");
  await expect(submit).toBeEnabled();
  await expect(dialog.getByAltText("2.jpg")).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(posts).toBe(0);

  async function loseResponse(submit: Locator) {
    // Stop the real multipart POST only after Django commits. Replaying it with
    // route.fetch() can omit file bytes from Chromium file-backed request bodies.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Fetch.enable", {
      patterns: [{ urlPattern: "*/api/trips/*/photos", requestStage: "Response" }],
    });
    const paused = new Promise<{ requestId: string; responseStatusCode?: number }>((resolve) => {
      cdp.once("Fetch.requestPaused", resolve);
    });
    await activate(submit);
    const response = await paused;
    expect(response.responseStatusCode).toBe(201);
    await expect(dialog.getByRole("status")).toHaveText("Uploading photos…");
    await expect(submit).toBeDisabled();
    await expect(button("Take photo")).toBeDisabled();
    await cdp.send("Fetch.failRequest", { requestId: response.requestId, errorReason: "Failed" });
    await cdp.detach();
    await expect(dialog.getByRole("alert")).toContainText("may already be saved");
  }

  await loseResponse(submit);
  await expect(dialog.getByRole("img")).toHaveCount(2);
  await activate(button("Retry upload"));
  await expect(gallery).toHaveCount(2);
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(gallery).toHaveCount(2);
  await expect(button("Upload photos")).toBeInViewport();
  await activate(button("Select"));
  await activate(page.getByRole("button", { name: /Select photo uploaded by Sam Bay/ }).first());
  await expect(page.getByText("1 selected")).toBeVisible();
  await activate(button("Select all"));
  await expect(page.getByText("2 selected")).toBeVisible();
  await activate(button("Clear"));
  await expect(button("Download 0 selected photos")).toBeDisabled();
  await activate(button("Exit selection mode"));
  if (touch) {
    const device = await page.context().newCDPSession(page);
    await device.send("Emulation.setDeviceMetricsOverride", {
      mobile: true, deviceScaleFactor: 1, width: 812, height: 375,
    });
    await device.send("Emulation.setSafeAreaInsetsOverride", { insets: { right: 44, bottom: 34 } });
    const library = button("Upload photos");
    await expect.poll(() => library.evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(812 - 44);
    await expect.poll(() => library.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(375 - 34);
    await expect(button("Take photo")).toBeInViewport({ ratio: 1 });
    await device.detach();
  }
  // A valid JPEG with trailing padding exceeds the per-file upload limit.
  const padded = Buffer.concat([await readFile("../3.jpg"), Buffer.alloc(10 * 1024 * 1024)]);
  await choose("Take photo", { name: "large.jpg", mimeType: "image/jpeg", buffer: padded });
  await expect(dialog.getByAltText("large.webp")).toBeVisible();
  if (touch) await activate(button("Cancel"));
  else await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await choose("Take photo", ["../3.jpg"]);
  await loseResponse(button("Upload 1 photo"));
  await activate(button("Cancel"));
  await expect(gallery).toHaveCount(3);
  await expect(dialog).toHaveCount(0);
  await choose("Take photo", ["../4.jpg"]);
  await expect(dialog.getByAltText("4.jpg")).toBeVisible();
  const other = await page.context().newPage();
  await other.setExtraHTTPHeaders({ "X-Real-IP": touch ? "192.0.2.178" : "192.0.2.179" });
  await other.goto("/settings");
  if (touch) await other.getByRole("button", { name: "Open sidebar" }).tap();
  await activate(other.getByRole("button", { name: "Log out" }));
  await expect(other).toHaveURL(/\/login$/);
  await other.close();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/login$/);
  expect(posts).toBe(3);
});
