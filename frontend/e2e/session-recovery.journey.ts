import { expect, test } from "@playwright/test";

test("reconnect checks the current cookie once before reading friends", { tag: "@window-recovery" }, async ({ page, context }, info) => {
  await context.setExtraHTTPHeaders({ "X-Real-IP": info.project.use.hasTouch ? "192.0.2.217" : "192.0.2.218" });
  async function signIn(role: string) {
    const response = await page.request.post("/api/auth/login", {
      data: { email: `${role}-${info.project.name}@example.test`, password: "testpass123!" },
    });
    expect(response.ok()).toBe(true);
  }
  await signIn("captain");

  // Let the page load, then disconnect at the first session check.
  let offline = true;
  let checks = 0;
  let reads = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/friends") reads++;
  });
  await page.route("**/api/auth/me", async (route) => {
    if (!offline) {
      checks++;
      return route.continue();
    }
    await context.setOffline(true);
    return route.abort("internetdisconnected");
  });
  await page.goto("/friends", { waitUntil: "domcontentloaded" });
  await expect(page.getByText(/^Next check in/)).toBeVisible();
  expect(reads).toBe(0);

  // A second sign-in replaces the HttpOnly cookie while the page is waiting.
  await signIn("guest");
  offline = false;
  await context.setOffline(false);
  await expect(page.getByRole("group", { name: "Alex Lake" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Sam Hill" })).toHaveCount(0);
  expect(checks).toBe(1);
  expect(reads).toBe(1);
});

test("a throttled session check waits for the server, then reopens the page", { tag: "@window-recovery" }, async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "X-Real-IP": info.project.use.hasTouch ? "198.51.100.62" : "198.51.100.61" });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`taxi5-${info.project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const trips = page.getByRole("heading", { name: "My Trips" });
  await expect(trips).toBeVisible();

  // Spend the real refresh budget for this address.
  const last = await page.evaluate(async () => {
    let status = 200;
    for (let i = 0; i < 12 && status === 200; i += 1) status = (await fetch("/api/auth/me")).status;
    return status;
  });
  expect(last).toBe(429);

  const checks: number[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/auth/me") checks.push(Date.now());
  });
  const refused = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/me");
  await page.reload();
  const response = await refused;
  expect(response.status()).toBe(429);
  const wait = Number(response.headers()["retry-after"]) * 1000;
  expect(wait).toBeGreaterThan(0);

  await expect(page.getByRole("heading", { name: "We couldn’t check your session yet" })).toBeVisible();
  await expect(page.getByText(/^Next check in \d+ seconds?\.$/)).toBeVisible();
  await expect(trips).toBeHidden();
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
  });

  await expect(trips).toBeVisible({ timeout: wait + 15_000 });
  await expect(page).toHaveURL(/\/$/);
  expect(checks).toHaveLength(2);
  expect(checks[1] - checks[0]).toBeGreaterThanOrEqual(wait);
});
