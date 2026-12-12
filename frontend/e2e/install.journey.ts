import { expect, test, type Locator } from "@playwright/test";

test("anonymous browsers can install from a stable root even on a public link", async ({ page, request }) => {
  await page.goto("/join#synthetic");
  await expect(page).toHaveURL(/\/join$/);
  await expect(page.getByRole("heading", { name: "Trip invitation" })).toBeVisible();
  expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "/apple-touch-icon.png");

  const favicon = await request.get("/favicon.ico", { maxRedirects: 0 });
  expect(favicon.status()).toBe(200);
  expect(favicon.headers()["content-type"]).toContain("image/x-icon");
  const lookalike = await request.get("/favicon.ico.bak", { maxRedirects: 0 });
  expect(lookalike.status()).toBe(307);
  expect(new URL(lookalike.headers().location, lookalike.url()).href).toBe(new URL("/login", page.url()).href);
  const manifest = await request.get("/manifest.webmanifest", { maxRedirects: 0 });
  expect(manifest.status()).toBe(200);
  expect(manifest.headers()["content-type"]).toContain("application/manifest+json");
  const icons = [
    { src: "/goplan-192.png", sizes: "192x192", type: "image/png" },
    { src: "/goplan-512.png", sizes: "512x512", type: "image/png" },
    { src: "/goplan-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ];
  expect(await manifest.json()).toMatchObject({
    name: "GoPlan", start_url: "/", id: "/", scope: "/", display: "standalone", icons,
  });
  for (const { src, sizes } of [...icons, { src: "/apple-touch-icon.png", sizes: "180x180" }]) {
    const response = await request.get(src, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("image/png");
    expect(await page.evaluate(async (url) => {
      const icon = new Image();
      icon.src = url;
      await icon.decode();
      return `${icon.naturalWidth}x${icon.naturalHeight}`;
    }, src)).toBe(sizes);
  }
  const session = await page.context().newCDPSession(page);
  expect((await session.send("Page.getAppManifest")).errors).toEqual([]);
  expect((await session.send("Page.getInstallabilityErrors")).installabilityErrors).toEqual([]);
});

test("Settings uses each install offer once and keeps ordinary sign-in working", async ({ page, context, baseURL }, info) => {
  const touch = info.project.use.hasTouch;
  await page.setExtraHTTPHeaders({ "X-Real-IP": touch ? "192.0.2.234" : "192.0.2.233" });
  const activate = (target: Locator) => touch ? target.tap() : target.press("Enter");
  const install = page.getByRole("button", { name: "Install GoPlan" });
  async function openMenu() {
    if (touch) await activate(page.getByRole("button", { name: "Open sidebar" }));
  }
  async function signIn(account: string) {
    await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel("Email", { exact: true }).fill(`${account}-${info.project.name}@example.test`);
    await page.getByLabel("Password", { exact: true }).fill("testpass123!");
    await activate(page.getByRole("button", { name: "Sign in", exact: true }));
    await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
  }
  async function settings() {
    await openMenu();
    await activate(page.getByRole("link", { name: "Settings" }));
    await expect(page.getByText("GoPlan on this device")).toBeVisible();
  }
  // Headless shell has no native install dialog. Simulate browser choices only.
  async function offer(choice: "dismissed" | "failed" | "accepted") {
    const deferred = await page.evaluate((outcome) => {
      const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
        async prompt() {
          if (!navigator.userActivation.isActive || outcome === "failed") throw new Error();
          return { outcome };
        },
      });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }, choice);
    expect(deferred).toBe(true);
  }

  await context.addCookies([{ name: "refresh_token", value: "expired", httpOnly: true, url: baseURL }]);
  await page.goto("/");
  await signIn("taxi0");
  await settings();
  await expect(install).toBeHidden();
  await activate(page.getByText("How to install"));
  await expect(page.getByText(/open GoPlan in Safari/)).toBeVisible();
  await openMenu();
  await activate(page.getByRole("button", { name: "Log out" }));
  await signIn("taxi3");

  await offer("dismissed");
  await settings();
  await activate(install);
  await expect(page.getByText(/Installation dismissed/)).toBeVisible();
  await expect(install).toBeHidden();
  await offer("failed");
  await activate(install);
  await expect(page.getByText(/Couldn’t open/)).toBeVisible();
  await offer("accepted");
  await activate(install);
  await expect(page.getByText("Installation requested.")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await expect(page.getByText("GoPlan is installed.")).toBeVisible();
  await expect(install).toBeHidden();
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  await page.reload();
  await expect(page.getByText("GoPlan is installed.")).toBeVisible();
  await expect(install).toBeHidden();
});
