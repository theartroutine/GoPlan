import { expect, test, type Locator, type Page } from "@playwright/test";

import { manageTrip, openTripActions, openTripSection, timelineLink } from "./responsive";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const panel = (page: Page) => page.getByRole("main");
const checklistApi = "**/api/trips/*/checklist";

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function openTimeline(page: Page, role: "lead" | "member") {
  // Simulate missed checklist hints only for the existing 403 and 409 races.
  await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        this.addEventListener("message", (event) => {
          if (!document.body?.hasAttribute("data-miss-checklist")) return;
          const hint = JSON.parse(event.data);
          if (hint.type === "trip.invalidated" && hint.domain === "checklist") event.stopImmediatePropagation();
        });
      }
    };
  });
  await openOverview(page, role, test.info().project.name);
  await activate(timelineLink(page));
  await expect(page).toHaveURL(/\/timeline$/);
  await expect(panel(page).getByRole("heading", { level: 1, name: "Timeline" })).toBeVisible();
  await expect(button(page, "Trip checklist")).toHaveCount(0);
}

async function openOverview(page: Page, role: "lead" | "member", group: string) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`tasks-${role}-${group}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  const heading = page.getByRole("heading", { name: "Forest camp", exact: true });
  await activate(page.getByRole("link").filter({ has: heading }));
  await expect(page.getByRole("region", { name: "Itinerary", exact: true })).toContainText("0 of 1 day planned");
}

test("captain and assignee prepare a trip without itinerary days", async ({ page, browser }) => {
  const phone = test.info().project.use.hasTouch;
  const ip = phone ? 75 : 72;
  await page.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${ip}` });
  const member = await browser.newPage({ extraHTTPHeaders: { "X-Real-IP": `192.0.2.${ip + 1}` } });
  await openTimeline(page, "lead");
  await expect(page.getByText("Start building your timeline")).toBeVisible();
  await page.route("**/api/trips/*/timeline", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText("Failed to load timeline.")).toBeVisible();
  await activate(button(page, "Try again"));
  await expect(page.getByText("Start building your timeline")).toBeVisible();

  await page.route(checklistApi, (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await openTripSection(page, "Checklist");
  await expect(panel(page).getByRole("heading", { level: 1, name: "Checklist" })).toBeVisible();
  await activate(button(page, "Retry checklist"));
  await expect(panel(page)).toContainText("No tasks yet.");
  await openTimeline(member, "member");
  await expect(button(member, "Add day")).toHaveCount(0);
  await openTripSection(member, "Checklist");
  await expect(panel(member)).toContainText("No tasks yet.");
  await activate(button(page, "Add task"));
  const title = "Pack " + "X".repeat(190);
  await expect(page.getByLabel("Task name")).toBeFocused();
  await page.getByLabel("Task name").fill(title);
  await expect(page.getByRole("form", { name: "New task" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  async function assign(name: string) {
    const trigger = button(page, "Assigned to");
    await activate(trigger);
    await activate(page.getByRole("menuitemradio", { name, exact: true }));
    await expect(trigger).toHaveAccessibleDescription(name);
  }
  await assign("Sam Green");
  await activate(timelineLink(page));
  await expect(panel(page).getByRole("heading", { name: "Timeline", level: 1 })).toBeVisible();
  await openTripSection(page, "Checklist");
  await activate(button(page, "Resume task"));
  await expect(page.getByLabel("Task name")).toHaveValue(title);
  await expect(button(page, "Assigned to")).toHaveAccessibleDescription("Sam Green");
  await activate(button(page, "Cancel"));
  await expect(page.getByRole("alertdialog", { name: "Discard changes?" })).toBeVisible();
  await activate(button(page, "Keep Editing"));
  await expect(page.getByLabel("Task name")).toHaveValue(title);
  await page.route(checklistApi, async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    expect(response.headers()["cache-control"]).toContain("no-store");
    await route.fulfill({ status: 503, json: { detail: "Lost confirmation" } });
  }, { times: 1 });
  await activate(button(page, "Save task"));
  await expect(page.getByRole("form", { name: "New task" }).getByRole("alert")).toContainText("Lost confirmation");
  await activate(button(page, "Save task"));
  await expect(panel(page)).toContainText("0 of 1 done");
  await expect(panel(page)).toContainText("Sam Green");
  await expect(button(page, "Add task")).toBeFocused();
  await expect(page.getByRole("progressbar", { name: "Trip tasks completed" })).toHaveAttribute("aria-valuetext", "0 of 1 done");
  expect(await panel(page).evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await expect(panel(member)).toContainText("0 of 1 done");
  await activate(button(member, "Mine"));
  await expect(button(member, "Add task")).toHaveCount(0);
  const box = member.getByRole("checkbox", { name: title });
  const toggle = () => phone ? box.tap() : box.press("Space");
  await activate(button(page, `Edit task: ${title}`));
  const draft = page.getByLabel("Task name");
  await draft.fill("Unsent edit");
  const response = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  await page.route(checklistApi, async (route) => {
    started.resolve();
    await response.promise;
    await route.continue();
  }, { times: 1 });
  const reconnect = () => page.evaluate(() => window.dispatchEvent(new Event("online")));
  const refreshedDraft = page.waitForResponse(checklistApi);
  await reconnect();
  await started.promise;
  await expect(draft).toBeFocused();
  response.resolve();
  await (await refreshedDraft).finished();

  // The dedicated page keeps an unsent edit across a failed background read.
  await page.route(checklistApi, (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await reconnect();
  const failure = page.getByRole("dialog").getByRole("alert");
  await expect(failure).toContainText("Could not load the checklist.");
  await expect(draft).toHaveValue("Unsent edit");
  await expect(button(page, "Save task")).toBeDisabled();
  await reconnect();
  await expect(failure).toHaveCount(0);
  await expect(button(page, "Save task")).toBeEnabled();
  await expect(draft).toHaveValue("Unsent edit");
  await expect(draft).toBeFocused();
  await toggle();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("This task changed");
  await expect(draft).toHaveValue("Unsent edit");
  await expect(draft).toBeFocused();
  await expect(button(page, "Save task")).toBeDisabled();
  await activate(button(page, "Cancel"));
  await expect(panel(page)).toContainText("1 of 1 done");
  await toggle();
  await expect(panel(page)).toContainText("0 of 1 done");
  await page.evaluate(() => document.body.setAttribute("data-miss-checklist", ""));
  // Let the member finish revalidating their own completion before we simulate
  // missing the next reassignment. An in-flight GET can otherwise see the new owner.
  const refreshed = member.waitForResponse((response) =>
    response.url().endsWith("/checklist") && response.request().method() === "GET" && response.ok(),
  );
  if (phone) await box.tap();
  else await box.press("Space");
  await expect(panel(member)).toContainText("1 of 1 done");
  if (!phone) await expect(box).toBeFocused();
  await activate(button(member, "Outstanding"));
  await expect(panel(member)).toContainText("All tasks done.");
  await activate(button(member, "All"));
  await (await refreshed).finished();
  // The captain's copy predates the member's completion.
  await activate(button(page, `Edit task: ${title}`));
  await page.getByLabel("Task name").fill("Stale edit");
  await activate(button(page, "Save task"));
  await expect(panel(page)).toContainText("This task changed");
  await page.evaluate(() => document.body.removeAttribute("data-miss-checklist"));
  await member.evaluate(() => document.body.setAttribute("data-miss-checklist", ""));
  await expect(panel(page)).toContainText("1 of 1 done");
  await activate(button(page, `Edit task: ${title}`));
  await page.getByLabel("Task name").fill("Tent");
  await assign("Mia Lin");
  await activate(button(page, "Save task"));
  await expect(panel(page)).toContainText("Mia Lin (you)");
  if (phone) await box.tap();
  else await box.press("Space");
  await expect(panel(member)).toContainText("You can only change completion");
  await expect(member.getByRole("checkbox", { name: "Tent" })).toBeDisabled();
  await member.evaluate(() => document.body.removeAttribute("data-miss-checklist"));
  const captainBox = page.getByRole("checkbox", { name: "Tent" });
  if (phone) await captainBox.tap();
  else await captainBox.press("Space");
  await expect(panel(page)).toContainText("0 of 1 done");
  await expect(panel(member)).toContainText("0 of 1 done");
  await activate(button(page, "Mine"));
  await activate(button(page, "Edit task: Tent"));
  await assign("Unassigned");
  await activate(button(page, "Save task"));
  await expect(panel(page)).toContainText("No tasks assigned to you.");
  await expect(button(page, "Mine")).toBeFocused();
  await activate(button(page, "All"));
  await expect(panel(page)).toContainText("Unassigned");
  await expect(panel(member)).toContainText("Unassigned");
  await activate(button(page, "Delete task: Tent"));
  await expect(button(page, "Cancel")).toBeFocused();
  await activate(button(page, "Cancel"));
  await activate(button(page, "Delete task: Tent"));
  await activate(button(page, "Delete task"));
  await expect(panel(page)).toContainText("No tasks yet.");
  await expect(button(page, "All")).toBeFocused();
  await expect(panel(member)).toContainText("No tasks yet.");

  for (const viewer of [page, member]) {
    await activate(viewer.getByRole("link", { name: "Overview", exact: true }));
    await expect(viewer.getByRole("main").getByText("Planning", { exact: true })).toBeVisible();
    const itinerary = viewer.getByRole("region", { name: "Itinerary", exact: true });
    await expect(itinerary).toContainText("0 of 1 day planned");
    await expect(itinerary.getByRole("link", { name: "Open Timeline" })).toHaveAttribute("href", /\/timeline$/);
  }
  await member.close();
});

// Separate accounts keep each journey within the normal per-user request limit.
test("a trip without itinerary days starts and ends in both browsers", async ({ page, browser }) => {
  const { name, use } = test.info().project;
  const ip = use.hasTouch ? 70 : 60;
  await page.setExtraHTTPHeaders({ "X-Real-IP": `203.0.113.${ip}` });
  const member = await browser.newPage({ extraHTTPHeaders: { "X-Real-IP": `203.0.113.${ip + 1}` } });
  await openOverview(page, "lead", `lifecycle-${name}`);
  await openOverview(member, "member", `lifecycle-${name}`);
  await expect(manageTrip(member)).toHaveCount(0);
  await expect(button(member, "Add day")).toHaveCount(0);
  await activate(button(page, "Add day"));
  const addDay = page.getByRole("dialog", { name: "Add Day" });
  const dayName = addDay.getByRole("textbox", { name: "Day name", exact: true });
  await expect(dayName).toBeEditable();
  await expect(dayName).not.toHaveAttribute("required");
  await expect(addDay.getByRole("button", { name: /^Pick a date/ })).toBeEnabled();
  await activate(addDay.getByRole("button", { name: "Cancel", exact: true }));
  await expect(addDay).toBeHidden();
  await openTripActions(page);
  await activate(button(page, "Start trip"));
  await activate(button(page, "Yes, start"));
  await expect(member.getByRole("main").getByText("Ongoing", { exact: true })).toBeVisible();
  await expect(manageTrip(member)).toHaveCount(0);
  await expect(page.getByRole("main").getByText("Ongoing", { exact: true })).toBeVisible();
  await openTripActions(page);
  await activate(button(page, "Cancel trip"));
  await activate(button(page, "Yes, cancel"));
  await expect(member.getByRole("main").getByText("Cancelled", { exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByText("Cancelled", { exact: true })).toBeVisible();
  await expect(manageTrip(page)).toHaveCount(0);
  await expect(manageTrip(member)).toHaveCount(0);
  await member.close();
});
