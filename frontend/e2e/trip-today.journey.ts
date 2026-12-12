import { expect, test, type Locator } from "@playwright/test";

test("Today follows Tokyo time, shares the Overview read and returns from the right stop", async ({ page }, info) => {
  const phone = info.project.use.hasTouch;
  const activate = (target: Locator) => phone ? target.tap() : target.press("Enter");
  await page.setExtraHTTPHeaders({ "X-Real-IP": phone ? "192.0.2.62" : "192.0.2.61" });
  await page.clock.setFixedTime(new Date("2030-06-01T14:59:00Z"));
  const joined = Promise.withResolvers<void>();
  page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    if (String(payload).includes('"trip.subscribed"')) joined.resolve();
  }));
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`today-${phone ? "member" : "lead"}-${info.project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(page.getByRole("button", { name: "Sign in", exact: true }));

  const timeline = "**/api/trips/*/timeline";
  let reads = 0;
  await page.route(timeline, async (route) => {
    reads++;
    if (reads === 1) {
      // Exercise a failed initial read spanning the real subscription handshake.
      await joined.promise;
      return route.fulfill({ status: 503, json: { detail: "Please retry" } });
    }
    await route.continue();
  });
  const heading = page.getByRole("heading", { name: "Kyoto mornings", exact: true });
  await page.getByRole("link").filter({ has: heading }).click();
  const response = page.waitForResponse((res) => res.url().endsWith("/timeline") && res.ok());
  await activate(page.getByRole("button", { name: "Try again" }));
  expect(await (await response).json()).toMatchObject({
    trip_timezone: "Asia/Tokyo", permissions: { can_edit_timeline: !phone },
    sections: [{ section_date: "2030-06-01", activities: [] }, { section_date: "2030-06-02", is_in_trip_range: true }],
  });
  const toggle = page.getByRole("button", { name: "Today", exact: true });
  const today = page.getByRole("region", { name: /^Today/ });
  await activate(toggle);
  await expect(today).toContainText("No activities planned for today.");
  await expect(page.getByRole("heading", { name: "Breakfast" })).toBeVisible();
  expect(reads).toBe(2);

  // The UTC device is still on June 1. Hold the foreground refresh to check privacy.
  const release = Promise.withResolvers<void>();
  await page.route(timeline, async (route) => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  await page.clock.setFixedTime(new Date("2030-06-01T22:30:00Z"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText("Checking the itinerary…")).toBeVisible();
  await expect(today).toBeHidden();
  release.resolve();
  await expect(today).toContainText("07:30 · Asia/Tokyo");
  await expect(today).toContainText(/Now\s*07:00–08:00\s*Breakfast/);
  await expect(today).toContainText(/Up next\s*08:15\s*Train to Nara/);
  await expect(today).toContainText("North gate");
  await expect(today.getByRole("listitem").filter({ hasText: "Assigned to you" }))
    .toContainText(phone ? "Breakfast" : "Train to Nara");
  await expect(today.getByRole("link", { name: "Open directions to Kyoto Station" }))
    .toHaveAttribute("href", "https://share.here.com/r/Kyoto%20Station");
  await expect(today.getByRole("listitem")).toHaveCount(14);
  expect(await today.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  const train = today.getByRole("link", { name: "Train to Nara" });
  const id = new URL(await train.evaluate((el: HTMLAnchorElement) => el.href)).searchParams.get("activity");
  await activate(train);
  await expect(page).toHaveURL(new RegExp(`/timeline\\?day=[^&]+&activity=${id}$`));
  await expect(page.locator(`#timeline-activity-${id}`)).toBeInViewport();
  await expect(page.getByRole("button", { name: "Edit Train to Nara" })).toHaveCount(phone ? 0 : 1);
  await page.goBack();
  await expect(today).toContainText("Train to Nara");
  await activate(today.getByRole("link", { name: "View expenses" }));
  await expect(page).toHaveURL(/\/expenses$/);
  await page.goBack();
  await expect(today).toBeVisible();
  await page.route(timeline, (route) => route.fulfill({ status: 404, json: { error_code: "TRIP_NOT_FOUND" } }));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText(/Trip access lost/)).toBeVisible();
  await expect(page.getByText("Breakfast")).toHaveCount(0);
});
