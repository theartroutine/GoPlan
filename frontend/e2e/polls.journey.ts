import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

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
  const failReads = (route: Route) => route.request().method() === "GET"
    ? route.fulfill({ status: 503, json: {} }) : route.continue();
  await page.route("**/polls", failReads);
  await openTrip(page, "lead");
  await expect(button(page, "Retry")).toBeVisible();
  await page.unroute("**/polls", failReads);
  await activate(button(page, "Retry"));
  await expect(polls(page)).toContainText("No polls yet");
  // Drop the transport with a committed vote still in flight. Only a rejoin
  // and a fresh authenticated read can recover this missing hint.
  await member.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        this.addEventListener("message", (event) => {
          if (!document.body?.hasAttribute("data-drop-vote")) return;
          const hint = JSON.parse(event.data);
          if (hint.type === "trip.invalidated" && hint.domain === "polls") {
            document.body.removeAttribute("data-drop-vote");
            event.stopImmediatePropagation();
            this.close();
          }
        });
      }
    };
  });
  await openTrip(member, "voter");
  await expect(polls(member)).toContainText("No polls yet");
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
  // Both the committed POST's socket echo and the online event can read polls.
  // Keep reads unavailable until retry, regardless of which arrives first.
  await page.route("**/polls", failReads);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("alert")).toContainText("Could not load polls");
  await expect(page.getByLabel("Question")).toHaveValue(question);
  await expect(button(page, "Create poll")).toBeDisabled();
  await page.unroute("**/polls", failReads);
  await activate(button(page, "Retry"));
  await expect(button(page, "Create poll")).toBeEnabled();
  await activate(button(page, "Create poll"));
  await expect(polls(page).getByRole("article")).toHaveCount(1);
  await expect(polls(page)).toContainText(question);
  await expect(polls(page)).toContainText("Open · 0 votes");
  await expect(polls(member)).toContainText("Open · 0 votes");
  const pendingVote = member.getByRole("link", { name: /awaiting your vote/ });
  await expect(pendingVote).toBeVisible();
  await member.evaluate(() => document.body.setAttribute("data-drop-vote", ""));
  const reconnected = member.waitForEvent("websocket");
  await activate(button(page, /^Waterfall/));
  await reconnected;
  await expect(polls(page)).toContainText("Your vote");

  await expect(polls(member)).toContainText("Open · 1 vote");
  await expect(button(member, "New poll")).toHaveCount(0);
  await expect(button(member, "Close voting")).toHaveCount(0);
  await activate(button(page, "New poll"));
  const draft = page.getByLabel("Question");
  await draft.fill("Keep this draft");
  await activate(button(member, /^Lake/));
  await expect(polls(member)).toContainText("2 votes · Tie");
  await expect(page.locator("article")).toContainText("2 votes · Tie");
  // This member has no other actions. Loading and failed reads keep the region mounted.
  await expect(member.getByRole("region", { name: "Your pending actions" })).toHaveCount(0);
  await expect(pendingVote).toHaveCount(0);
  await expect(draft).toHaveValue("Keep this draft");
  await expect(draft).toBeFocused();
  await activate(button(page, "Cancel"));
  const changed = Date.now();
  await activate(button(member, /^Waterfall/));
  await expect(button(member, /^Waterfall/)).toHaveAttribute("aria-pressed", "true");
  await expect(polls(member)).not.toContainText("Tie");
  await expect(button(page, /^Waterfall/)).toContainText("2 votes");
  console.log(`Vote change visible after ${Date.now() - changed} ms`);
  for (const viewer of [page, member]) {
    expect(await polls(viewer).evaluate((node) => node.scrollWidth <= node.clientWidth &&
      document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await activate(button(page, "Close voting"));
  await expect(button(page, "Cancel")).toBeFocused();
  await activate(button(page, "Close poll"));
  await expect(polls(page)).toContainText("Closed · 2 votes");
  await expect(polls(member)).toContainText("Closed · 2 votes");
  await expect(button(member, /^Lake/)).toHaveCount(0);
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
  await expect(member.getByText(/Trip access lost|Trip not found or you are not a member/)).toBeVisible();
  // Returning online cannot revive the removed member's private panel.
  await member.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(member.getByText(/Trip access lost|Trip not found or you are not a member/)).toBeVisible();
  await expect(member.getByText(question)).toHaveCount(0);
  await member.close();
});
