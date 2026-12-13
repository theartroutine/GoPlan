import { expect, test, type Locator, type Page } from "@playwright/test";

import { openTripSection, timelineLink, tripMenu, tripNav } from "./responsive";

test("trip badges lead to authorized panels and clear after a vote or task", async ({ page, browser }, info) => {
  const phone = info.project.use.hasTouch;
  const activate = (target: Locator) => phone ? target.tap() : target.press("Enter");
  const ip = phone ? 113 : 111;
  async function visit(viewer: Page, role: "lead" | "member") {
    if (phone) await viewer.setViewportSize({ width: 375, height: 667 });
    await viewer.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${role === "member" ? ip : ip + 1}` });
    await viewer.goto("/login");
    await viewer.getByLabel("Email", { exact: true }).fill(`pending-${role}-${info.project.name}@example.test`);
    await viewer.getByLabel("Password", { exact: true }).fill("testpass123!");
    await activate(viewer.getByRole("button", { name: "Sign in", exact: true }));
    const heading = viewer.getByRole("heading", { name: "Pier weekend", exact: true });
    await activate(viewer.getByRole("link").filter({ has: heading }));
  }

  await page.route("**/attention", (route) => route.fulfill({ status: 503, json: {} }));
  await visit(page, "member");
  await expect(page.getByRole("button", { name: "Retry actions" })).toBeVisible();
  await page.unroute("**/attention");
  const success = page.waitForResponse((res) => res.url().endsWith("/attention") && res.ok());
  await activate(page.getByRole("button", { name: "Retry actions" }));
  const response = await success;
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(await response.json()).toEqual({
    role: "MEMBER", status: "PLANNING", unvoted_polls: 1, assigned_tasks: 1, review_proposals: null,
  });
  const nav = tripNav(page);
  await expect(nav.getByRole("link")).toHaveCount(phone ? 4 : 10);
  await expect(nav.getByRole("button", { name: "Leave Trip" })).toHaveCount(0);
  expect(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(nav.getByRole("link", { name: "Expenses" })).not.toHaveAttribute("aria-describedby");
  await expect(nav.getByRole("link", { name: "Overview" })).not.toHaveAttribute("aria-describedby");
  await expect(timelineLink(page)).not.toHaveAttribute("aria-describedby");
  if (phone) expect(await nav.evaluate((el) => el.clientHeight)).toBe(60);

  async function checkTools(polls: number, tasks: number) {
    if (phone) {
      await nav.getByRole("button", { name: "Menu", exact: true }).tap();
      await expect(tripMenu(page).getByRole("link")).toHaveCount(6);
    }
    const tools = phone ? tripMenu(page) : nav;
    await expect(tools.getByRole("link", { name: "Polls" }))
      .toHaveAccessibleDescription(polls ? `Polls awaiting your vote: ${polls}` : "");
    await expect(tools.getByRole("link", { name: "Checklist" }))
      .toHaveAccessibleDescription(tasks ? `Incomplete tasks assigned to you: ${tasks}` : "");
    if (phone) {
      await tripMenu(page).getByRole("button", { name: "Close menu" }).tap();
      await expect(tripMenu(page)).toBeHidden();
    }
  }

  // A read in progress temporarily hides every badge. Wait for a verified zero.
  function countsAfterWrite(tasks: number) {
    return page.waitForResponse(async (res) => {
      if (!res.url().endsWith("/attention") || !res.ok()) return false;
      const counts = await res.json();
      return counts.unvoted_polls === 0 && counts.assigned_tasks === tasks && counts.review_proposals === null;
    });
  }

  const main = page.getByRole("main");
  const overview = page.url();
  await checkTools(1, 1);
  await expect(main.getByRole("region", { name: "Your pending actions" })).toHaveCount(0);
  await expect(main.getByRole("button", { name: /^(Polls|Documents|Add a description|Edit description)/ })).toHaveCount(0);
  await openTripSection(page, "Polls");
  const poll = main.getByRole("article").filter({ hasText: "Breakfast?" });
  const cafe = poll.getByRole("button", { name: /^Cafe/ });
  await expect(cafe).toBeInViewport({ ratio: 1 });
  const voted = countsAfterWrite(1);
  await activate(cafe);
  await expect(cafe).toHaveAttribute("aria-pressed", "true");
  if (!phone) await expect(cafe).toBeFocused();
  await expect(poll.getByText("Your vote", { exact: true })).toBeVisible();
  await voted;
  await checkTools(0, 1);
  await page.goBack();
  await expect(nav.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  await openTripSection(page, "Checklist");
  const mine = main.getByRole("button", { name: "Mine", exact: true });
  await expect(main.getByText("Buy snacks")).toBeVisible();
  await activate(mine);
  await expect(mine).toHaveAttribute("aria-pressed", "true");
  await expect(main.getByText("Buy snacks")).toHaveCount(0);
  const task = main.getByRole("checkbox", { name: "Pack raincoats" });
  const completed = countsAfterWrite(0);
  if (phone) await task.tap();
  else await task.press("Space");
  await expect(task).toBeChecked();
  await completed;
  await checkTools(0, 0);
  await page.goBack();
  await expect(nav.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");

  // Previously shared links must still land on the right data after the shortcuts move.
  await page.goto(overview + "?polls=1#polls");
  await expect(page).toHaveURL((url) => url.pathname === new URL("polls", overview).pathname && !url.search);
  await expect(cafe).toHaveAttribute("aria-pressed", "true");
  await page.goto(new URL("timeline?checklist=1", overview).href);
  await expect(page).toHaveURL(new URL("checklist", overview).href);
  await expect(main.getByText("Buy snacks")).toBeVisible();
  await page.goto(new URL("timeline?checklist=mine", overview).href);
  await expect(page).toHaveURL(new URL("checklist?filter=mine", overview).href);
  await expect(main.getByRole("heading", { name: "Checklist", level: 1 })).toBeVisible();
  await expect(mine).toHaveAttribute("aria-pressed", "true");
  await expect(mine).toBeFocused();
  await expect(task).toBeChecked();
  await expect(main.getByText("Buy snacks")).toHaveCount(0);
  await openTripSection(page, "Members");
  const leave = page.getByRole("main").getByRole("button", { name: "Leave Trip" });
  await leave.scrollIntoViewIfNeeded();
  await expect(leave).toBeInViewport({ ratio: 1 });

  const lead = await browser.newPage();
  await visit(lead, "lead");
  const expenses = tripNav(lead).getByRole("link", { name: "Expenses", exact: true });
  await expect(expenses).toHaveAccessibleDescription("Expense proposals to review: 1");
  await expect(lead.getByRole("main").getByRole("link", { name: /proposals to review/ })).toHaveCount(0);
  await activate(expenses);
  const panel = lead.getByRole("region", { name: "Expense proposals" });
  await expect(panel.getByRole("button", { name: /Ferry/ })).toBeVisible();
  const proposals = lead.url() + "#proposals";
  await lead.goBack();
  await lead.goto(proposals);
  await expect(panel).toBeFocused();
  await expect(panel.getByRole("button", { name: /Ferry/ })).toBeInViewport();
  await lead.close();
});
