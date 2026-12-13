import { expect, test, type Locator } from "@playwright/test";

test("installed trip deep links keep navigation and Chat inside the visible window", async ({ page }, info) => {
  const phone = info.project.use.hasTouch;
  const activate = (target: Locator) => phone ? target.tap() : target.press("Enter");
  await page.setExtraHTTPHeaders({ "X-Real-IP": phone ? "192.0.2.162" : "192.0.2.161" });
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email", { exact: true }).fill(`taxi2-${info.project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(page.getByRole("button", { name: "Sign in", exact: true }));
  const trip = page.getByRole("link").filter({ has: page.getByRole("heading", { name: "Taxi weekend", exact: true }) });
  await expect(trip).toBeVisible();
  const path = `${await trip.getAttribute("href")}/chat`;

  const detail = /\/api\/trips\/[^/]+$/;
  await page.route(detail, route => route.fulfill({ status: 503, json: {} }));
  await page.goto(path);
  const home = page.getByRole("link", { name: "Back to dashboard" });
  await expect(page.getByText("Failed to load trip.")).toBeVisible();
  await expect(home).toBeHidden();
  // Only the test enters fullscreen. Chromium evaluates the actual display-mode query.
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect.poll(() => page.evaluate(() => matchMedia("(display-mode: fullscreen)").matches)).toBe(true);
  await expect(home).toBeInViewport({ ratio: 1 });
  await page.unroute(detail);
  await activate(page.getByRole("button", { name: "Retry", exact: true }));
  const nav = page.getByRole("navigation", { name: "Trip", exact: true });
  const input = page.getByRole("textbox", { name: "Message" });
  const send = page.getByRole("button", { name: "Send message" });
  const leave = nav.getByRole("button", { name: "Leave Trip" });
  await expect(input).toBeVisible();
  await expect(nav.getByRole("link")).toHaveCount(7);
  await expect(leave).toBeInViewport({ ratio: 1 });
  if (phone) {
    const cdp = await page.context().newCDPSession(page);
    // Resize the emulated device, since Chromium won't resize a fullscreen OS window.
    const resize = (width: number, height: number) => cdp.send("Emulation.setDeviceMetricsOverride", {
      mobile: true, deviceScaleFactor: 1, width, height,
    });
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 44, bottom: 34 } });
    for (const height of [812, 667, 320]) {
      await resize(375, height);
      await expect.poll(() => nav.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(44);
      expect(await nav.evaluate(el => [el.scrollWidth <= el.clientWidth, el.clientHeight])).toEqual([true, 96]);
      await expect(leave).toBeInViewport({ ratio: 1 });
      await input.tap();
      await input.fill("A multiline draft\n".repeat(12));
      await expect(input).toBeFocused();
      await expect.poll(() => send.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(height - 34);
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(height);
      expect(await page.getByRole("main").evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
    }
    await resize(812, 375);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { left: 44, right: 44, bottom: 21 } });
    await expect.poll(() => home.evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThanOrEqual(44);
    await expect(send).toBeInViewport({ ratio: 1 });
    await activate(page.getByRole("button", { name: "Open sidebar" }));
    await expect(page.getByRole("button", { name: "Close sidebar" })).toBeFocused();
    await page.keyboard.press("Escape");
  }
  await activate(leave);
  await expect(page.getByRole("alertdialog")).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(leave).toBeFocused();
  await activate(home);
  await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
  await page.goBack();
  await expect(home).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());
  await expect(home).toBeHidden();
});

test("home-screen fallback respects anonymous entry, expired sessions and account changes", async ({ page, context }, info) => {
  const phone = info.project.use.hasTouch;
  await page.setExtraHTTPHeaders({ "X-Real-IP": phone ? "192.0.2.164" : "192.0.2.163" });
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  const home = page.getByRole("link", { name: "GoPlan home" });
  await page.goto("/join#invalid");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Reopen the original invitation");
  await expect(page).toHaveURL(/\/join$/);
  await expect(home).toHaveAttribute("href", "/login");
  await page.goto("/share/memories/unavailable");
  await expect(page.getByText("404", { exact: true })).toBeVisible();
  await home.press("Enter");
  await expect(page).toHaveURL(/\/login$/);

  async function signIn(account: string) {
    await page.getByLabel("Email", { exact: true }).fill(`${account}-${info.project.name}@example.test`);
    await page.getByLabel("Password", { exact: true }).fill("testpass123!");
    const login = page.waitForResponse(response => response.url().endsWith("/api/auth/login"));
    await page.getByRole("button", { name: "Sign in", exact: true }).press("Enter");
    expect((await login).ok()).toBe(true);
    await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
  }
  await signIn("taxi4");
  await page.goto("/join");
  await home.press("Enter");
  await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
  const trip = page.getByRole("link").filter({ has: page.getByRole("heading", { name: "Museum weekend", exact: true }) });
  await expect(trip).toBeVisible();
  const path = `${await trip.getAttribute("href")}/overview`;
  if (phone) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 44, bottom: 34 } });
    await trip.tap();
    await page.getByRole("link", { name: "Member", exact: true }).tap();
    const invite = page.getByRole("button", { name: "Invite", exact: true });
    const sheet = page.getByRole("dialog", { name: "Invite friends" });
    await invite.tap();
    await expect(sheet.getByText("No eligible friends to invite.")).toBeVisible();
    await expect.poll(() => sheet.evaluate(el => el.getBoundingClientRect().bottom)).toBe(778);
    expect(await sheet.evaluate(el => el.clientHeight)).toBeLessThan(300);
    await sheet.getByRole("button", { name: "Cancel" }).tap();
  }
  await context.addCookies([{ name: "refresh_token", value: "expired", url: new URL(page.url()).origin, httpOnly: true }]);
  await page.goto(path);
  await expect(page).toHaveURL(/\/login$/);
  await signIn("taxi3");
  await page.goto(path);
  await expect(page.getByText("Trip not found or you are not a member.")).toBeVisible();
  await page.getByRole("link", { name: "Back to dashboard" }).press("Enter");
  await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
  await expect(trip).toHaveCount(0);
});
