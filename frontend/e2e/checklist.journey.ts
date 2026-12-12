import { expect, test, type Locator, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const panel = (page: Page) => page.getByRole("region", { name: "Trip checklist" });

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
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`tasks-${role}-${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  const heading = page.getByRole("heading", { name: "Forest camp", exact: true });
  await activate(page.getByRole("link").filter({ has: heading }));
  await activate(page.getByRole("link", { name: "Timeline", exact: true }));
  await expect(panel(page)).toBeVisible();
}

test("captain and assignee prepare a trip without itinerary days", async ({ page, browser }) => {
  const phone = test.info().project.use.hasTouch;
  const ip = phone ? 75 : 72;
  await page.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${ip}` });
  const member = await browser.newPage({ extraHTTPHeaders: { "X-Real-IP": `192.0.2.${ip + 1}` } });
  await openTimeline(page, "lead");
  await expect(page.getByText("Start building your timeline")).toBeVisible();
  await page.route("**/checklist", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await activate(button(page, "Trip checklist"));
  await activate(button(page, "Retry checklist"));
  await expect(panel(page)).toContainText("No tasks yet.");
  await openTimeline(member, "member");
  await activate(button(member, "Trip checklist"));
  await expect(panel(member)).toContainText("No tasks yet.");
  await activate(button(page, "Add task"));
  const title = "Pack " + "X".repeat(190);
  await expect(page.getByLabel("Task name")).toBeFocused();
  await page.getByLabel("Task name").fill(title);
  const select = page.getByLabel("Assigned to");
  await select.selectOption({ label: await select.getByRole("option", { name: /Sam Green/ }).innerText() });
  await page.route("**/checklist", async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    expect(response.headers()["cache-control"]).toContain("no-store");
    await route.fulfill({ status: 503, json: { detail: "Lost confirmation" } });
  }, { times: 1 });
  await activate(button(page, "Save task"));
  await expect(page.getByRole("alert")).toContainText("Lost confirmation");
  await activate(button(page, "Save task"));
  await expect(panel(page)).toContainText("0 of 1 done");
  await expect(panel(page)).toContainText("Sam Green");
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
  await page.route("**/checklist", async (route) => {
    started.resolve();
    await response.promise;
    await route.continue();
  }, { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await started.promise;
  await expect(draft).toBeFocused();
  response.resolve();

  // A failed timeline read must not tear down an independently authorized task.
  await page.route("**/timeline", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  const resume = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await resume();
  const timelineError = page.getByText("Failed to load timeline.");
  await expect(timelineError).toBeVisible();
  await expect(draft).toHaveValue("Unsent edit");
  await resume();
  await expect(timelineError).toHaveCount(0);
  await expect(draft).toBeFocused();
  await toggle();
  await expect(page.getByRole("alert")).toContainText("This task changed");
  await expect(draft).toHaveValue("Unsent edit");
  await expect(draft).toBeFocused();
  await expect(button(page, "Save task")).toBeDisabled();
  await activate(button(page, "Cancel"));
  await expect(panel(page)).toContainText("1 of 1 done");
  await toggle();
  await expect(panel(page)).toContainText("0 of 1 done");
  await page.evaluate(() => document.body.setAttribute("data-miss-checklist", ""));
  if (phone) await box.tap();
  else await box.press("Space");
  await expect(panel(member)).toContainText("1 of 1 done");
  if (!phone) await expect(box).toBeFocused();
  await activate(button(member, "Outstanding"));
  await expect(panel(member)).toContainText("All tasks done.");
  await activate(button(member, "All"));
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
  await select.selectOption({ label: await select.getByRole("option", { name: /Mia Lin/ }).innerText() });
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
  await select.selectOption({ label: "Unassigned" });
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
    await expect(viewer.getByText("Planning", { exact: true })).toBeVisible();
  }
  await activate(button(page, "Start trip"));
  await activate(button(page, "Yes, start"));
  await expect(member.getByText("Ongoing", { exact: true })).toBeVisible();
  await activate(button(page, "Cancel trip"));
  await activate(button(page, "Yes, cancel"));
  await expect(member.getByText("Cancelled", { exact: true })).toBeVisible();
  await member.close();
});
