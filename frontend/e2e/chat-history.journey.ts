import { expect, test } from "@playwright/test";

test("read earlier chat pages and return to the latest message", async ({ page }, info) => {
  const phone = info.project.use.hasTouch;
  await page.setExtraHTTPHeaders({ "X-Real-IP": phone ? "192.0.2.81" : "192.0.2.80" });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`reader-${info.project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const heading = page.getByRole("heading", { name: "Lake walk", exact: true });
  await page.getByRole("link").filter({ has: heading }).click();
  const chat = page.getByRole("link", { name: "Chat", exact: true });
  if (phone) await chat.tap();
  else await chat.press("Enter");

  const history = page.getByRole("region", { name: "Chat history" });
  const latest = history.getByText(/^Stop 120/);
  await expect(latest).toBeInViewport();
  const earlier = history.getByRole("button", { name: "Load earlier" });
  await earlier.scrollIntoViewIfNeeded();
  const first = history.getByText("Stop 91", { exact: true });
  await expect(first).toBeInViewport();
  const y = () => first.evaluate(el => el.getBoundingClientRect().top);
  const before = await y();
  if (phone) await earlier.tap();
  else await earlier.press("Enter");
  await expect(history.getByRole("listitem").first()).toHaveAttribute("aria-setsize", "60");
  await expect.poll(async () => Math.abs((await y()) - before)).toBeLessThan(2);

  // Emulate a late layout change above the reader, after the page has settled.
  await history.getByRole("listitem").first().evaluate((row) => {
    row.style.paddingBottom = "125px";
  });
  await expect.poll(async () => Math.abs((await y()) - before)).toBeLessThan(2);

  for (const total of [90, 120]) {
    await history.press("Home");
    await expect(history.getByRole("listitem").first()).toHaveAttribute("aria-setsize", String(total));
  }
  await history.press("Home");
  await expect(history.getByText("Stop 1", { exact: true })).toBeInViewport();
  expect(await history.getByTestId("chat-message").count()).toBeLessThan(80);
  await history.press("End");
  await expect(latest).toBeInViewport();
  const composer = page.getByRole("textbox", { name: "Message" });
  await expect(composer).toBeInViewport();

  if (!phone) {
    await page.keyboard.press("Tab");
    const previous = history.getByRole("button", { name: "Show previous messages" });
    await expect(previous).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(history.locator('[role="group"]:focus')).toBeInViewport();
    await history.getByRole("button", { name: "Select message" }).press("Enter");
    await expect(history.getByRole("button", { pressed: true })).toBeFocused();
    await previous.press("Enter");
    const focused = history.locator("[data-message-select]:focus");
    await expect(focused).toBeInViewport();
    await page.keyboard.press("Shift+Tab");
    await expect.poll(() => focused.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    })).toBe(true);
  }
});
