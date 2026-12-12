import { expect, test, type Locator, type Page } from "@playwright/test";

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const polls = (page: Page) => page.getByRole("region", { name: "Trip polls" });

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function openTrip(page: Page, role: "lead" | "voter") {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`poll-${role}-${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  const heading = page.getByRole("heading", { name: "Forest weekend", exact: true });
  await activate(page.getByRole("link").filter({ has: heading }));
  await activate(button(page, /^Polls/));
}

test("a captain and member decide together without changing the itinerary", async ({ page, browser }) => {
  const ip = test.info().project.use.hasTouch ? 84 : 82;
  await page.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${ip}` });
  const member = await browser.newPage({ extraHTTPHeaders: { "X-Real-IP": `192.0.2.${ip + 1}` } });
  await page.route("**/polls", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await openTrip(page, "lead");
  await activate(button(page, "Retry"));
  await expect(polls(page)).toContainText("No polls yet");
  await activate(button(page, "New poll"));
  const question = "Which trail? " + "Q".repeat(187);
  const long = "Waterfall " + "A".repeat(90);
  await page.getByLabel("Question").fill(question);
  await page.getByLabel("Choice 1").fill(long);
  await page.getByLabel("Choice 2").fill("Lake");
  await page.route("**/polls", async (route) => {
    const result = await route.fetch();
    expect(result.status()).toBe(201);
    expect(result.headers()["cache-control"]).toContain("no-store");
    await route.fulfill({ status: 503, json: { detail: "Lost confirmation" } });
  }, { times: 1 });
  await activate(button(page, "Create poll"));
  await expect(page.getByRole("alert")).toContainText("Lost confirmation");
  // The next access check also fails. Keep the draft and its original request ID.
  await page.route("**/polls", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("alert")).toContainText("Could not load polls");
  await expect(page.getByLabel("Question")).toHaveValue(question);
  await expect(button(page, "Create poll")).toBeDisabled();
  await activate(button(page, "Retry"));
  await expect(button(page, "Create poll")).toBeEnabled();
  await activate(button(page, "Create poll"));
  await expect(polls(page).getByRole("article")).toHaveCount(1);
  await expect(polls(page)).toContainText(question);
  await expect(polls(page)).toContainText("Open · 0 votes");
  await activate(button(page, /^Waterfall/));
  await expect(polls(page)).toContainText("Your vote");

  await openTrip(member, "voter");
  await expect(polls(member)).toContainText("Open · 1 vote");
  await expect(button(member, "New poll")).toHaveCount(0);
  await expect(button(member, "Close voting")).toHaveCount(0);
  await activate(button(member, /^Lake/));
  await expect(polls(member)).toContainText("2 votes · Tie");
  await activate(button(member, /^Waterfall/));
  await expect(button(member, /^Waterfall/)).toHaveAttribute("aria-pressed", "true");
  await expect(polls(member)).not.toContainText("Tie");
  await activate(button(page, "Refresh polls"));
  await expect(button(page, /^Waterfall/)).toContainText("2 votes");
  for (const viewer of [page, member]) {
    expect(await polls(viewer).evaluate((node) => node.scrollWidth <= node.clientWidth &&
      document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await activate(button(page, "Close voting"));
  await expect(button(page, "Cancel")).toBeFocused();
  await activate(button(page, "Close poll"));
  await expect(polls(page)).toContainText("Closed · 2 votes");
  await member.context().setOffline(true);
  await activate(button(member, "Refresh polls"));
  await expect(button(member, "Retry")).toBeVisible();
  await member.context().setOffline(false);
  await expect(polls(member)).toContainText("Closed · 2 votes");
  await expect(polls(member)).toContainText("Your vote");
  await expect(button(member, /^Lake/)).toHaveCount(0);
  await activate(page.getByRole("link", { name: "Member", exact: true }));
  await activate(button(page, "Remove Test User"));
  await activate(button(page, "Remove"));
  await expect(page.getByText("1 member in this trip")).toBeVisible();
  // Recheck the open panel even if the removal notification was missed while offline.
  await member.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(member.getByText(/Trip access lost|Trip not found or you are not a member/)).toBeVisible();
  await expect(member.getByText(question)).toHaveCount(0);
  await member.close();
});
