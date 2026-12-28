import { expect, test, type Locator, type Page } from "@playwright/test";

import { checkMemberActions, checkShortComposer, manageTrip, openTripActions, openTripSection, timelineLink } from "./responsive";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });
const firstDay = (page: Page) => page.getByRole("link", { name: /^Open day: Day 1, / });
const text = (page: Page, value: string) => page.getByText(value, { exact: true });

async function activate(target: Locator) {
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.click();
}

async function login(page: Page, role: "captain" | "guest" | "artist") {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`${role}-${test.info().project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
}

async function createTrip(page: Page, name: string, role: "captain" | "artist") {
  await login(page, role);
  await activate(link(page, "+ New trip"));
  await page.getByLabel("Trip name").fill(name);
  await page.getByLabel("Destination").fill("Hoi An");
  // A single day next month keeps the reminder in the future across month boundaries.
  for (const picker of ["Pick start date", "Pick end date"]) {
    await activate(button(page, picker));
    await page.getByRole("button", { name: /next month/i }).click();
    await page.getByRole("gridcell").filter({ hasText: /^15$/ }).getByRole("button").click();
    await expect(page.getByRole("grid")).toHaveCount(0);
  }
  await activate(button(page, "Create trip"));
  await expect(page.getByRole("heading", { name, exact: true, level: 1 })).toBeVisible();
  await expect(page.getByRole("main").getByAltText(`${name} cover`)).toHaveCount(0);
}

async function joinTrip(page: Page, guest: Page) {
  const invite = page.getByRole("main").getByRole("link", { name: "Invite", exact: true });
  await expect(invite).toHaveAttribute("href", /\/trips\/[^/]+\/members$/);
  await expect(link(page, "View all members")).toHaveCount(0);
  await activate(invite);
  await expect(page).toHaveURL(/\/members$/);
  await activate(button(page, "Invite"));
  await text(page, "Sam Hill").click();
  await activate(button(page, "Invite (1)"));
  await expect(text(page, "Invite friends")).toBeHidden();

  await login(guest, "guest");
  await activate(button(guest, "Notifications"));
  await activate(button(guest, "Accept"));
  await expect(guest.getByText("You joined the trip")).toBeVisible();
  await guest.goto(page.url());
  await expect(text(guest, "Alex Lake")).toBeVisible();
  await expect(text(guest, "2 members in this trip")).toBeVisible();
  await expect(button(guest, "Leave Trip")).toBeVisible();
  await expect(button(guest, "Invite")).toHaveCount(0);
}

async function schedule(page: Page, guest: Page) {
  await activate(timelineLink(guest));
  await activate(firstDay(guest));
  await expect(firstDay(guest)).toHaveAttribute("aria-current", "page");
  await expect(guest.getByRole("button", { name: /^Add activity to / })).toHaveCount(0);
  await activate(timelineLink(page));
  await activate(firstDay(page));
  await expect(firstDay(page)).toHaveAttribute("aria-current", "page");
  await activate(button(page, "Add activity to Day 1"));
  const add = page.getByRole("dialog", { name: "Add Activity" });
  await add.getByLabel("Title *").fill("Market visit");
  await expect(add.getByRole("radio", { name: "At time" })).toBeChecked();
  await add.getByLabel("Start time *").fill("09:30");
  await add.getByLabel("Meeting point").fill("East entrance");
  await activate(add.getByLabel("Assignee", { exact: true }));
  await activate(page.getByRole("menuitemradio", { name: "Sam Hill", exact: true }));
  await activate(add.getByText("More Details", { exact: true }));
  await activate(button(page, "30m"));
  await activate(add.getByRole("button", { name: "Add activity", exact: true }));
  await expect(text(page, "Market visit")).toBeVisible();
  await expect(text(guest, "Market visit")).toBeVisible();
  await expect(button(guest, "Change status")).toBeEnabled();
  await expect(button(guest, "Edit Market visit")).toHaveCount(0);
  await page.reload();
  await activate(button(page, "Edit Market visit"));
  const edit = page.getByRole("dialog", { name: "Edit Activity" });
  await expect(edit.getByLabel("Meeting point")).toHaveValue("East entrance");
  await expect(edit.getByLabel("Assignee", { exact: true })).toContainText("Sam Hill");
  await activate(edit.getByText("More Details", { exact: true }));
  await expect(button(page, "30m")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
}

async function send(page: Page, message: string) {
  await page.getByRole("textbox", { name: "Message" }).fill(message);
  await activate(button(page, "Send message"));
}

async function chat(page: Page, guest: Page) {
  await activate(link(guest, "Chat"));
  await activate(link(page, "Chat"));
  if (test.info().project.use.hasTouch) await checkShortComposer(page);
  await send(page, "Meet at the gate");
  await expect(text(guest, "Meet at the gate")).toBeVisible();
  if (test.info().project.use.hasTouch) {
    await button(guest, "Message actions").tap();
    await button(guest, "Add reaction").tap();
    await expect(guest.getByRole("dialog", { name: "Pick a reaction" })).toBeInViewport({ ratio: 1 });
    await button(guest, "Add reaction").tap();
  }
  const reconnect = guest.waitForEvent("websocket", ws => ws.url().endsWith("/ws/realtime"));
  await guest.evaluate(() => window.dispatchEvent(new Event("drop-connection")));
  const socket = await reconnect;
  await socket.waitForEvent("framereceived", {
    predicate: frame => String(frame.payload).includes("chat.subscribed"),
    timeout: 10_000,
  });
  await send(page, "Gate two");
  await expect(text(guest, "Gate two")).toBeVisible();

  // Guest verifies English single/bulk hide actions without altering captain's history.
  const revealMessageActions = async (row: Locator, messageText: string) => {
    if (test.info().project.use.hasTouch) {
      const actions = row.getByRole("button", { name: "Message actions" });
      if (await actions.isVisible()) await actions.tap();
    } else {
      await row.getByText(messageText, { exact: true }).hover();
    }
  };
  const secondGuestRow = guest
    .getByTestId("chat-message")
    .filter({ hasText: "Gate two" });
  await revealMessageActions(secondGuestRow, "Gate two");
  await expect(secondGuestRow.getByRole("button", { name: "Remove message" })).toHaveCount(0);
  await activate(secondGuestRow.getByRole("button", { name: "Hide message for me" }));
  const singleHideDialog = guest.getByRole("dialog", { name: "Hide message for me?" });
  await expect(singleHideDialog.getByText(/Other trip members can still see it/)).toBeVisible();
  await expect(singleHideDialog.getByText(/Delete for everyone/)).toHaveCount(0);
  await activate(singleHideDialog.getByRole("button", { name: "Cancel" }));
  await expect(singleHideDialog).toBeHidden();

  await revealMessageActions(secondGuestRow, "Gate two");
  await activate(secondGuestRow.getByRole("button", { name: "Select message" }));
  await activate(
    guest
      .getByTestId("chat-message")
      .filter({ hasText: "Meet at the gate" })
      .getByRole("button", { name: "Select message" }),
  );
  await expect(guest.getByText("2 selected")).toBeVisible();
  await activate(button(guest, "Hide for me"));
  const bulkDialog = guest.getByRole("alertdialog", { name: "Hide 2 messages for me?" });
  await expect(bulkDialog).toContainText("from your chat history only");
  await expect(bulkDialog).toContainText("Other trip members will still see them.");
  await activate(bulkDialog.getByRole("button", { name: "Cancel" }));
  await expect(bulkDialog).toBeHidden();
  await expect(guest.getByText("2 selected")).toBeVisible();
  await activate(button(guest, "Hide for me"));
  await activate(guest.getByRole("button", { name: "Hide 2 messages", exact: true }));
  await expect(guest.getByText("Meet at the gate", { exact: true })).toHaveCount(0);
  await expect(guest.getByText("Gate two", { exact: true })).toHaveCount(0);
  if (!test.info().project.use.hasTouch) {
    await expect(guest.getByRole("region", { name: "Chat history" })).toBeFocused();
  }
  await guest.reload();
  await expect(guest.getByRole("region", { name: "Chat history" })).toBeVisible();
  await expect(guest.getByText("Meet at the gate", { exact: true })).toHaveCount(0);
  await expect(guest.getByText("Gate two", { exact: true })).toHaveCount(0);
  await expect(text(page, "Meet at the gate")).toBeVisible();
  await expect(text(page, "Gate two")).toBeVisible();

  // Captain deletes their own recent message for everyone and both see the English tombstone.
  await send(page, "Wrong turn");
  await expect(text(guest, "Wrong turn")).toBeVisible();
  const captainWrongTurn = page
    .getByTestId("chat-message")
    .filter({ hasText: "Wrong turn" });
  await revealMessageActions(captainWrongTurn, "Wrong turn");
  await activate(captainWrongTurn.getByRole("button", { name: "Remove message" }));
  const removeDialog = page.getByRole("dialog", { name: "Remove message?" });
  await activate(removeDialog.getByLabel(/Delete for everyone/));
  await activate(removeDialog.getByRole("button", { name: "Delete for everyone", exact: true }));
  await expect(text(page, "This message was deleted")).toBeVisible();
  await expect(text(guest, "This message was deleted")).toBeVisible();

  await activate(timelineLink(guest));
  await activate(firstDay(guest));
  await expect(firstDay(guest)).toHaveAttribute("aria-current", "page");
  await expect(text(guest, "Market visit")).toBeVisible();
  await send(page, "@GoPlanAI suggest a walk");
  await expect(text(page, "Riverside walk")).toBeVisible();
  await activate(button(page, "Confirm"));
  await expect(page.getByRole("img", { name: "Confirmed" })).toBeVisible();
  await expect(text(guest, "Riverside walk")).toBeVisible();
}

async function settle(page: Page, guest: Page) {
  await activate(link(page, "Overview"));
  await expect(manageTrip(page)).toHaveAttribute("aria-expanded", "false");
  await expect(link(page, "Edit trip")).toBeHidden();
  await expect(button(page, "Start trip")).toBeHidden();
  await expect(button(page, "Cancel trip")).toBeHidden();
  if (!test.info().project.use.hasTouch) {
    const trigger = manageTrip(page);
    await trigger.hover();
    await expect(link(page, "Edit trip")).toBeVisible();
    await trigger.click();
    await page.mouse.move(0, 0);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(trigger).toBeFocused();
  }
  await openTripActions(page);
  await expect(link(page, "Edit trip")).toHaveAttribute("href", /\/trips\/[^/]+\/edit$/);
  await expect(button(page, "Cancel trip")).toBeVisible();
  await activate(button(page, "Start trip"));
  await activate(button(page, "Yes, start"));
  await expect(page.getByRole("main").getByText("Ongoing", { exact: true })).toBeVisible();
  await openTripActions(page);
  await expect(button(page, "Complete trip")).toBeVisible();
  await activate(link(page, "Expenses"));
  await activate(link(guest, "Expenses"));
  await expect(text(guest, "No expenses yet")).toBeVisible();
  // Hold the next ticket until the write has committed without a listener.
  const resume = Promise.withResolvers<void>();
  const paused = Promise.withResolvers<void>();
  await guest.route("**/api/realtime/ws-ticket", async (route) => {
    paused.resolve();
    await resume.promise;
    await route.continue();
  }, { times: 1 });
  await guest.evaluate(() => window.dispatchEvent(new Event("drop-connection")));
  await paused.promise;
  await activate(button(page, "Add expense").first());
  await page.getByLabel("Expense name").fill("Lunch");
  await page.getByLabel("Total amount").fill("120000");
  await activate(button(page, "Create expense"));
  await activate(button(page, "Open Lunch"));
  await expect(button(guest, "Open Lunch")).toHaveCount(0);
  resume.resolve();
  await activate(button(guest, "Open Lunch"));
  await activate(button(page, "Edit contribution for Alex Lake"));
  await page.getByLabel("Amount Alex Lake contributed").fill("120000");
  await activate(button(page, "Save contribution for Alex Lake"));
  // Alex paid the whole lunch, so their difference is positive.
  await expect(page.getByRole("complementary", { name: "Expense details" })).toContainText(/\+[\d.,]+\s*₫/);
  await expect(guest.getByRole("complementary", { name: "Expense details" })).toContainText(/\+[\d.,]+\s*₫/);
  await activate(button(guest, "Close expense details"));
  await activate(button(page, "Close expense details"));
  await activate(link(page, "Overview"));
  await openTripActions(page);
  await activate(button(page, "Complete trip"));
  await expect(page.getByRole("alertdialog")).toContainText("Finalize the settlement in Expenses");
  await expect(button(page, "Yes, complete")).toHaveCount(0);
  await activate(link(page, "Go to Expenses"));
  await activate(button(page, "Finalize settlement"));
  await activate(button(page, "Finalize"));
  const transfers = page.getByRole("region", { name: "Settlement transfer list" });
  await expect(transfers).toContainText(/60[.,]000/);
  await expect(text(page, "Not sent")).toBeVisible();

  await activate(button(guest, "I sent it"));
  await activate(button(guest, "Confirm"));
  await expect(text(guest, "Sent")).toBeVisible();
  await activate(button(page, "I received it"));
  await activate(button(page, "Confirm"));
  await expect(text(page, "Received")).toBeVisible();
  await expect(text(guest, "Received")).toBeVisible();
  await activate(link(page, "Overview"));
  await openTripActions(page);
  await activate(button(page, "Complete trip"));
  await expect(page.getByRole("alertdialog")).toContainText("No transfers outstanding");
  await expect(link(page, "View expenses")).toBeVisible();
  await activate(button(page, "Yes, complete"));
  await expect(page.getByRole("main").getByText("Completed", { exact: true })).toBeVisible();
  await expect(text(page, "Trip summary")).toBeVisible();
  await expect(link(page, "Expense report")).toBeVisible();
  await expect(button(page, "Complete trip")).toHaveCount(0);
  await expect(manageTrip(page)).toHaveCount(0);
  await openTripSection(page, "Members");
  await expect(text(page, "Sam Hill")).toBeVisible();
  await expect(button(page, "Remove Sam Hill")).toHaveCount(0);
  await expect(button(page, "Invite")).toHaveCount(0);
}

test("two friends plan, chat, settle and complete a trip", { tag: "@window-trip" }, async ({ page, browser }) => {
  const guest = await browser.newPage();
  const throttled: number[] = [];
  for (const viewer of [page, guest]) {
    viewer.on("response", (response) => {
      if (response.status() === 429) throttled.push(response.status());
    });
  }
  // Close the real transport once. Reconnection, tickets and messages stay on the real stack.
  await guest.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        window.addEventListener("drop-connection", () => this.close(), { once: true });
      }
    };
  });
  await test.step("Sign in and create a trip", () => createTrip(page, "Market day", "captain"));
  await test.step("Open the first free day from Overview without saving a stop", async () => {
    const itinerary = page.getByRole("region", { name: "Itinerary", exact: true });
    const day = itinerary.getByRole("link", { name: /Free day/ });
    await expect(day).toHaveAttribute("href", /\/timeline\?day=[^&]+$/);
    const href = await day.evaluate((el: HTMLAnchorElement) => el.pathname + el.search);
    await expect(itinerary.getByRole("link", { name: "Open Timeline" })).toHaveAttribute("href", href);
    await activate(itinerary.getByRole("button", { name: "Add activity", exact: true }));
    const dialog = page.getByRole("dialog", { name: "Add Activity" });
    await expect(dialog.getByLabel("Title *")).toBeEditable();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
  await test.step("Invite a friend and accept as a member", () => joinTrip(page, guest));
  await test.step("Check member actions", () =>
    checkMemberActions(page, guest, !!test.info().project.use.hasTouch),
  );
  await test.step("Save and reopen a timed reminder", () => schedule(page, guest));
  await test.step("Reconnect chat and confirm a local AI suggestion", () => chat(page, guest));
  // This journey compresses planning, travel and payment into one session.
  // Respect Django's 60 requests per user per minute, including background
  // reads. Keep both real sockets open and all throttle checks enabled.
  await test.step("Leave the planning request window before settlement", async () => {
    await new Promise((resolve) => setTimeout(resolve, 60_000));
  });
  await test.step("Block early completion, finalize and confirm payment", () => settle(page, guest));
  expect(throttled).toEqual([]);
});

test("publish and revoke a video made from five uploaded photos", async ({ page, browser }) => {
  const touch = test.info().project.use.hasTouch;
  const reads = "**/api/trips/*/{timeline,expenses}";
  const release = Promise.withResolvers<void>();
  if (touch) {
    await page.route(reads, async (route) => {
      await release.promise;
      await route.continue();
    });
  }
  await createTrip(page, "Photo day", "artist");
  await test.step("Save About inline and reopen the confirmed description", async () => {
    const overview = page.url();
    const description = "Five views of Hội An";
    const editor = page.getByRole("textbox", { name: "Description", exact: true });
    const add = button(page, "Add a description");
    if (touch) {
      // Both sections above About finish loading between finger down and finger up.
      await expect(page.getByText("Checking the itinerary…")).toBeVisible();
      await expect(page.getByText("Checking spending…")).toBeVisible();
      await add.scrollIntoViewIfNeeded();
      const box = await add.boundingBox();
      if (!box) throw new Error("Add a description is not on screen");
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const input = await page.context().newCDPSession(page);
      await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      release.resolve();
      await expect(page.getByText("Free day")).toBeVisible();
      await expect(page.getByText("No expenses yet.")).toBeVisible();
      await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await input.detach();
      await page.unroute(reads);
    } else {
      await add.click();
    }
    await expect(editor).toBeFocused();
    await editor.fill(description);
    const saved = page.waitForResponse((res) =>
      res.request().method() === "PATCH" && /\/api\/trips\/[^/]+$/.test(res.url()));
    await activate(button(page, "Save"));
    const response = await saved;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({ description });
    await expect(button(page, "Edit description")).toContainText(description);
    await expect(page).toHaveURL(overview);
    await page.reload();
    await activate(button(page, "Edit description"));
    await expect(editor).toHaveValue(description);
    await editor.fill("Unsaved change");
    await activate(button(page, "Cancel"));
    await expect(button(page, "Edit description")).toContainText(description);
    await expect(button(page, "Edit description")).toBeFocused();
  });
  await openTripSection(page, "Photos");
  const chooser = page.waitForEvent("filechooser");
  await activate(button(page, "Upload photos"));
  await (await chooser).setFiles(Array.from({ length: 5 }, (_, i) => `../${i}.jpg`));
  await activate(button(page, "Upload 5 photos"));
  await expect(page.getByAltText("Photo uploaded by Taylor Bay")).toHaveCount(5);
  await openTripSection(page, "Memories");
  await activate(button(page, "Create memory"));
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill("Five views");
  const photos = dialog.getByRole("checkbox");
  await expect(photos).toHaveCount(5);
  await expect(button(page, "Create memory")).toBeDisabled();
  for (const photo of await photos.all()) await photo.press("Space");
  await expect(dialog.getByText(/^5\/\d+ selected$/)).toBeVisible();
  await expect(button(page, "Create memory")).toBeEnabled();
  await activate(button(page, "Auto"));
  await dialog.getByRole("button", { name: "Create memory" }).click();
  await expect(button(page, "Play Five views")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("Trip members only")).toBeVisible();
  await activate(button(page, "Memory actions"));
  await activate(page.getByRole("menuitem", { name: "Rename" }));
  const rename = page.getByRole("dialog", { name: "Rename memory" });
  const title = rename.getByLabel("Title");
  await expect(title).toBeFocused();
  await title.fill("x".repeat(121));
  await expect(rename.getByText("121/120")).toBeVisible();
  await expect(rename.getByRole("button", { name: "Save" })).toBeDisabled();
  await title.fill("Five views at dusk");
  const renamed = page.waitForResponse((res) =>
    res.request().method() === "PATCH" && /\/api\/trips\/[^/]+\/memories\/[^/]+$/.test(res.url()));
  await title.press("Enter");
  expect((await renamed).request().postDataJSON()).toEqual({ title: "Five views at dusk" });
  await expect(rename).toHaveCount(0);
  if (!test.info().project.use.hasTouch) await expect(button(page, "Memory actions")).toBeFocused();
  await expect(button(page, "Play Five views at dusk")).toBeVisible();
  await activate(button(page, "Share"));
  await activate(button(page, "Enable public link"));
  await activate(button(page, "Make link public"));
  const url = await dialog.getByText(/^http:/).innerText();
  const visitor = await browser.newPage();
  expect(new URL(url).origin).toEqual(new URL(page.url()).origin);
  await visitor.goto(url);
  await expect(visitor.getByRole("heading", { name: "Five views at dusk" })).toBeVisible();
  const video = visitor.getByLabel("Five views at dusk video");
  await expect(video).toBeVisible();
  await expect(visitor.locator("body")).not.toContainText("Taylor Bay");
  await expect(visitor.locator("body")).not.toContainText("Five views of Hội An");
  const src = await video.getAttribute("src");
  if (!src?.startsWith("/api/share/memories/")) throw new Error("Expected a public media route");
  const range = await visitor.request.get(src, { headers: { Range: "bytes=0-31" } });
  expect(range.status()).toBe(206);
  expect((await range.body()).toString("ascii", 4, 8)).toBe("ftyp");
  await activate(button(page, "Disable link"));
  await expect(button(page, "Enable public link")).toBeVisible();
  await expect(dialog.getByText(/Only trip members/)).toBeVisible();
  await activate(button(page, "Close dialog"));
  await expect(page.getByText("Trip members only")).toBeVisible();
  expect((await visitor.request.get(src)).status()).toBe(404);
  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: "Video unavailable" })).toBeVisible();
  await expect(visitor.locator("body")).not.toContainText("Five views");
  await expect(video).toHaveCount(0);
});
