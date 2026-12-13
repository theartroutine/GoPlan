import { expect, test, type Locator } from "@playwright/test";

import { manageTrip, timelineLink, tripNav } from "./responsive";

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
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Kyoto mornings", level: 1, exact: true })).toBeVisible();
  await expect(main.getByText("Ongoing", { exact: true })).toBeVisible();
  await expect(main.getByAltText("Kyoto mornings cover")).toHaveCount(0);
  await expect(manageTrip(page)).toHaveCount(phone ? 0 : 1);
  const schedule = main.getByRole("region", { name: "Trip schedule" });
  const ruler = schedule.getByRole("group", { name: "Choose a stop in local time" });
  const selected = ruler.getByRole("button", { pressed: true });
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeVisible();
  await expect(schedule).toBeHidden();
  const response = page.waitForResponse((res) => res.url().endsWith("/timeline") && res.ok());
  await activate(retry);
  expect(await (await response).json()).toMatchObject({
    trip_timezone: "Asia/Tokyo", permissions: { can_edit_timeline: !phone },
    sections: [{ section_date: "2030-06-01", activities: [] }, { section_date: "2030-06-02", is_in_trip_range: true }],
  });
  const toggle = page.getByRole("button", { name: "Today", exact: true });
  const today = page.getByRole("region", { name: /^Today/ });
  await expect(ruler).toContainText("Now 23:59");
  await expect(schedule).not.toContainText(/GMT\+9|Asia\/Tokyo/);
  await expect(ruler.getByRole("button")).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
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
  await expect(schedule).toBeHidden();
  release.resolve();
  await expect(ruler).toContainText("Now 07:30");
  await expect(selected).toHaveAccessibleName(/07:00–08:00 Breakfast/);
  await expect(schedule).toContainText(/Destination Kyoto Station\s*Meet at North gate/);
  await expect(schedule).toContainText("Assigned to Sam Hill");
  await expect(today).toContainText(/Now\s*07:00–08:00\s*Breakfast/);
  await expect(today).toContainText(/Up next\s*08:15\s*Train to Nara/);
  await expect(today).toContainText("North gate");
  await expect(today.getByRole("listitem").filter({ hasText: "Assigned to you" }))
    .toContainText(phone ? "Breakfast" : "Train to Nara");
  await expect(today.getByRole("link", { name: "Open directions to Kyoto Station" }))
    .toHaveAttribute("href", "https://share.here.com/r/Kyoto%20Station");
  await expect(today.getByRole("listitem")).toHaveCount(14);
  expect(await today.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const overview = page.url();
  const beforeToggle = reads;
  const historyLength = await page.evaluate(() => history.length);
  await activate(toggle);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(today).toBeHidden();
  await expect(page).toHaveURL(overview);
  expect(reads).toBe(beforeToggle);

  // Just after breakfast, the train is next. Both stops can share a mark on narrow screens.
  await page.clock.setFixedTime(new Date("2030-06-01T23:05:00Z"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(ruler).toContainText("Now 08:05");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(today).toBeHidden();
  const afterRefresh = reads;
  await activate(toggle);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(today.getByRole("listitem")).toHaveCount(14);
  await expect(page).toHaveURL(overview);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  expect(reads).toBe(afterRefresh);
  await expect(selected).toHaveAccessibleName(/08:15 Train to Nara/);
  const upcoming = schedule.getByRole("heading", { name: "Train to Nara", level: 2 });
  await expect(upcoming).toBeVisible();
  await expect(schedule.getByText("Up next", { exact: true })).toHaveCount(0);
  await expect(toggle).not.toContainText(/\d+ stops/);
  const beforeChoice = reads;
  if (phone) {
    await expect(selected).toHaveAccessibleName(/2 stops/);
    const target = await selected.boundingBox();
    expect(target?.width).toBeGreaterThanOrEqual(44);
    expect(target?.height).toBeGreaterThanOrEqual(44);
    await selected.tap();
    const picker = page.getByRole("dialog", { name: "Choose a stop" });
    await picker.getByRole("button", { name: /Breakfast/ }).tap();
    await expect(picker).toBeHidden();
  } else {
    await selected.press("ArrowLeft");
  }
  await expect(selected).toBeFocused();
  await expect(selected).toHaveAccessibleName(/07:00–08:00 Breakfast/);
  await expect(schedule.getByRole("heading", { name: "Breakfast", level: 2 })).toBeVisible();
  await expect(schedule).toContainText("Earlier");
  const openTimeline = schedule.getByRole("link", { name: "Open Timeline" });
  const breakfast = today.getByRole("link", { name: "Breakfast" });
  const breakfastHref = await breakfast.evaluate((el: HTMLAnchorElement) => el.pathname + el.search);
  await expect(openTimeline).toHaveAttribute("href", breakfastHref);
  const back = schedule.getByRole("button", { name: /Return to next stop/ });
  await activate(back);
  await expect(back).toBeHidden();
  await expect(upcoming).toBeVisible();
  await expect(selected).toHaveAccessibleName(/08:15 Train to Nara/);
  await expect(selected).toBeFocused();
  expect(reads).toBe(beforeChoice);

  const train = today.getByRole("link", { name: "Train to Nara" });
  const id = new URL(await train.evaluate((el: HTMLAnchorElement) => el.href)).searchParams.get("activity");
  if (!id) throw new Error("Expected an activity link for Train to Nara");
  await expect(openTimeline).toHaveAttribute("href", new RegExp(`/timeline\\?activity=${id}$`));
  const target = page.locator(`#timeline-activity-${id}`);
  // The cached preview can show the stop, but only a fresh read should move focus.
  const allowRead = Promise.withResolvers<void>();
  await page.route(timeline, async (route) => {
    await allowRead.promise;
    await route.continue();
  }, { times: 1 });
  try {
    await activate(train);
    await expect(main.getByText("Checking for timeline updates...")).toBeVisible();
    await expect(target).not.toBeFocused();
  } finally {
    allowRead.resolve();
  }
  await expect(main.getByText("Checking for timeline updates...")).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/timeline\\?day=[^&]+&activity=${id}$`));
  const trainUrl = page.url();
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport();
  await expect(page.getByRole("button", { name: "Edit Train to Nara" })).toHaveCount(phone ? 0 : 1);
  await page.goBack();
  await expect(today).toContainText("Train to Nara");
  await expect(train).toBeFocused();
  await expect(train).toBeInViewport();
  await expect(today.getByRole("link", { name: "View expenses" })).toHaveCount(0);
  await activate(toggle);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await activate(tripNav(page).getByRole("link", { name: "Expenses", exact: true }));
  await expect(page).toHaveURL(/\/expenses$/);
  await page.goBack();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(today).toBeHidden();
  await activate(toggle);
  await expect(today).toBeVisible();
  await test.step("Filter the Tokyo timeline by day and return with browser Back", async () => {
    await activate(timelineLink(page));
    await expect(page).toHaveURL(/\/timeline$/);
    await expect(main.getByRole("heading", { name: "Timeline", level: 1, exact: true })).toBeVisible();
    const agenda = page.url();
    const days = main.getByRole("link", { name: /^Open day: / });
    await expect(days).toHaveCount(2);
    await expect(days.first()).toHaveAccessibleName("Open day: Day 1, Sat, Jun 1, 2030");
    await expect(days.last()).toHaveAccessibleName("Open day: Day 2, Sun, Jun 2, 2030");
    const firstDay = await days.first().evaluate((el: HTMLAnchorElement) => el.href);
    const secondDay = await days.last().evaluate((el: HTMLAnchorElement) => el.href);
    expect(trainUrl).toBe(`${secondDay}&activity=${id}`);
    const allDays = main.getByRole("link", { name: "All days", exact: true });
    const dayOne = main.getByRole("region", { name: "Day 1", exact: true });
    const dayTwo = main.getByRole("region", { name: "Day 2", exact: true });
    const stops = main.locator('[id^="timeline-activity-"]');
    const marker = main.locator("#timeline-now-marker");
    const now = marker.getByRole("separator", { name: "Current time: 08:05", exact: true });
    await expect(allDays).toHaveAttribute("aria-current", "page");
    await expect(dayOne).toContainText("No activities yet.");
    await expect(main.getByRole("link", { name: /^(Open activity:|Now ·)/ })).toHaveCount(0);
    await expect(now).toBeVisible();
    await expect(stops.first().or(marker).or(target).or(stops.nth(2))).toHaveText([
      /07:00.*Breakfast/, /08:05/, /08:15.*Train to Nara/, /Optional stop 1 /,
    ]);
    await expect(stops.last()).toContainText("Optional stop 12 ");
    await expect(main.getByRole("button", { name: /^(Trip checklist|Documents|Manage types)/ })).toHaveCount(0);
    await expect(main.getByRole("button", { name: "Save offline itinerary" })).toBeEnabled();
    await expect(dayOne.getByRole("button", { name: "Delete Day 1" })).toHaveCount(phone ? 0 : 1);
    await expect(dayTwo.getByRole("button", { name: "Delete Day 2" })).toHaveCount(0);

    async function checkRows(dayCount: number) {
      await expect(stops).toHaveCount(14);
      await expect(dayTwo).toContainText("Train to Nara");
      await expect(target).toContainText("Train to Nara");
      await expect(stops.first()).toContainText("North gate");
      await expect(stops.first()).toContainText("Sam Hill");
      await expect(stops.first().getByRole("link", { name: "Open directions to Kyoto Station" }))
        .toHaveAttribute("href", "https://share.here.com/r/Kyoto%20Station");
      await expect(stops.first().getByRole("button", { name: "Change status" })).toBeEnabled();
      await expect(target.getByRole("button", { name: "Change status" })).toHaveCount(phone ? 0 : 1);
      await expect(stops.getByRole("button", { name: "Change status" })).toHaveCount(phone ? 1 : 14);
      await expect(stops.getByRole("button", { name: /^Edit / })).toHaveCount(phone ? 0 : 14);
      await expect(stops.getByRole("button", { name: /^Delete / })).toHaveCount(phone ? 0 : 14);
      await expect(main.getByRole("button", { name: /^(Rename |Edit date for )/ })).toHaveCount(0);
      for (const name of [/^Edit Day [12]$/, /^Add activity to /]) {
        await expect(main.getByRole("button", { name })).toHaveCount(phone ? 0 : dayCount);
      }
      expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }

    await checkRows(2);
    await stops.last().scrollIntoViewIfNeeded();
    await expect(allDays).toBeInViewport({ ratio: 1 });
    await activate(days.last());
    await expect(page).toHaveURL(secondDay);
    await expect(days.last()).toHaveAttribute("aria-current", "page");
    await expect(dayTwo.getByRole("heading", { level: 2 })).toBeFocused();
    await expect(dayOne).toHaveCount(0);
    await checkRows(1);
    await page.goBack();
    await expect(page).toHaveURL(agenda);
    await expect(days.last()).toBeFocused();
    await expect(days.last()).toBeInViewport();
    await expect(dayOne).toBeVisible();
    await expect(target).toBeVisible();

    await activate(days.first());
    await expect(page).toHaveURL(firstDay);
    await expect(dayOne).toContainText("No activities yet.");
    await expect(stops).toHaveCount(0);
    await expect(now).toHaveCount(0);
    await activate(days.last());
    await expect(page).toHaveURL(secondDay);
    await expect(now).toBeVisible();
    await activate(allDays);
    await expect(page).toHaveURL(agenda);
    await expect(allDays).toHaveAttribute("aria-current", "page");
    await expect(days.last()).toBeFocused();
    await expect(dayOne).toBeVisible();
    await expect(target).toBeVisible();

    await page.goto(`${secondDay}&now=1`);
    await expect(marker).toBeFocused();
    await expect(now).toBeInViewport();
    await expect(dayOne).toHaveCount(0);
    await activate(allDays);
    await expect(page).toHaveURL(agenda);
    await activate(tripNav(page).getByRole("link", { name: "Overview", exact: true }));
    await expect(today).toBeVisible();
  });
  await page.route(timeline, (route) => route.fulfill({ status: 404, json: { error_code: "TRIP_NOT_FOUND" } }));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText(/Trip access lost/)).toBeVisible();
  await expect(schedule).toHaveCount(0);
  await expect(page.getByText("Breakfast")).toHaveCount(0);
});
