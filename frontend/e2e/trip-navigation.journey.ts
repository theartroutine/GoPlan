import { expect, test, type Locator, type Page } from "@playwright/test";

import { timelineLink, openTripSection, tripMenu, tripNav } from "./responsive";

async function checkDestinations(scope: Locator, names: string[], base: string) {
  const links = scope.getByRole("link");
  await expect(links).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    const link = links.nth(index);
    await expect(link).toHaveAccessibleName(name);
    const path = name === "Schedule" ? "timeline" : name.toLowerCase();
    await expect(link).toHaveAttribute("href", `${base}/${path}`);
    await expect(link).toBeInViewport({ ratio: 1 });
  }
  await expect(scope.getByRole("button", { name: "Leave Trip" })).toHaveCount(0);
}

async function checkEnlargedPhoneText(page: Page, switcher: Locator) {
  for (const size of ["150%", "200%"]) {
    await page.evaluate((fontSize) => { document.documentElement.style.fontSize = fontSize; }, size);
    await page.evaluate(() => document.fonts.ready);
    const labels = await tripNav(page).locator(":scope a, :scope button").evaluateAll((items) => items
      .filter((item) => item.getClientRects().length)
      .map((item) => {
        const range = document.createRange();
        range.selectNodeContents(item.lastChild ?? item);
        const box = item.getBoundingClientRect();
        const label = range.getBoundingClientRect();
        return {
          text: range.toString(),
          lines: range.getClientRects().length,
          fontSize: getComputedStyle(item).fontSize,
          inside: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
            && label.left >= box.left - 0.5 && label.right <= box.right + 0.5,
        };
      }));
    const fontSize = size === "150%" ? "18px" : "24px";
    expect(labels).toEqual(["Overview", "Timeline", "Expenses", "Chat", "Menu"]
      .map((text) => ({ text, lines: 1, fontSize, inside: true })));
    // The trip name keeps enough room to recognize the trip.
    const name = switcher.getByText("Taxi weekend", { exact: true });
    expect(await name.evaluate((node) => node.clientWidth)).toBeGreaterThan(100);
    expect(await page.getByRole("main").evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    await expect(page.getByRole("link", { name: "My trips", exact: true })).toBeInViewport({ ratio: 1 });
  }
  await switcher.tap();
  const choices = page.getByRole("dialog", { name: "Switch trip" });
  await expect(choices.getByRole("link", { name: /Taxi weekend/ })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(switcher).toBeFocused();
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
}

test("trip navigation keeps Chat reachable and returns from tools and Members", async ({ page }, info) => {
  const touch = info.project.use.hasTouch;
  await page.setExtraHTTPHeaders({ "X-Real-IP": touch ? "192.0.2.52" : "192.0.2.51" });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`taxi2-${info.project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const heading = page.getByRole("heading", { name: "Taxi weekend", exact: true });
  const trip = page.getByRole("link").filter({ has: heading });
  await expect(trip).toBeVisible();
  const base = await trip.getAttribute("href");
  if (!base) throw new Error("Expected a trip link");
  await trip.click();

  const nav = tripNav(page);
  const primary = ["Overview", "Timeline", "Expenses", "Chat"];
  const tools = ["Polls", "Checklist", "Documents"] as const;
  const media = ["Photos", "Memories"];
  const menu = nav.getByRole("button", { name: "Menu", exact: true });
  const sheet = tripMenu(page);
  const chat = nav.getByRole("link", { name: "Chat", exact: true });
  const members = nav.getByRole("link", { name: "Members", exact: true });
  const visibleLinks = touch ? primary : [
    "Overview", "Schedule", "Checklist", "Documents", "Expenses", "Chat", "Members", "Polls", ...media,
  ];
  if (!touch) {
    const group = nav.getByRole("group", { name: "Timeline", exact: true });
    await expect(group.getByRole("heading", { name: "Timeline", exact: true })).toBeVisible();
    await expect(group.getByRole("link")).toHaveText(["Schedule", "Checklist", "Documents"]);
    await expect(group.getByRole("button")).toHaveCount(0);
  }
  await checkDestinations(nav, visibleLinks, base);
  await expect(page.getByRole("link", { name: "My trips", exact: true })).toHaveAttribute("href", "/");
  await expect(page.getByRole("link", { name: "Back to dashboard" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: /^(Open|Collapse) sidebar$/ })).toHaveCount(0);
  const switcher = page.getByRole("button", { name: /Switch trip, Taxi weekend/ });
  await switcher.press("Enter");
  const choices = page.getByRole("dialog", { name: "Switch trip" });
  await expect(choices.getByRole("link", { name: /Taxi weekend/ })).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Escape");
  await expect(switcher).toBeFocused();

  if (touch) {
    await checkEnlargedPhoneText(page, switcher);
    await chat.tap();
  } else {
    const logoColumn = page.locator(".trip-shell > header > div").first();
    const rightEdge = (element: Locator) => element.evaluate((node) => node.getBoundingClientRect().right);
    expect(await rightEdge(logoColumn)).toBe(await rightEdge(nav));
    await page.evaluate(() => { document.documentElement.style.fontSize = "125%"; });
    await page.evaluate(() => document.fonts.ready);
    expect(await rightEdge(logoColumn)).toBe(await rightEdge(nav));
    const wrapped = await nav.getByRole("link").evaluateAll(links => links.filter(link => {
      const label = document.createRange();
      label.selectNodeContents(link.lastChild ?? link);
      return label.getClientRects().length > 1;
    }).map(link => link.textContent));
    expect(wrapped).toEqual([]);
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await chat.press("Enter");
    const viewport = page.getByRole("main");
    await expect(viewport).toBeFocused();
    await expect(viewport).toHaveCSS("outline-style", "none");
    await expect(chat).toHaveCSS("text-decoration-line", "underline");
  }
  await expect(chat).toHaveAttribute("aria-current", "page");
  await page.reload();
  await expect(chat).toHaveAttribute("aria-current", "page");
  await checkDestinations(nav, visibleLinks, base);
  await chat.focus();
  await page.keyboard.press("Tab");
  await expect(touch ? menu : members).toBeFocused();

  if (touch) {
    await menu.press("Space");
    await expect(sheet.getByRole("button", { name: "Close menu" })).toBeFocused();
    await checkDestinations(sheet, [...tools, "Members", ...media], base);
    await page.goBack();
    await expect(sheet).toBeHidden();
    await expect(menu).toBeFocused();
    await expect(chat).toHaveAttribute("aria-current", "page");
  }

  const main = page.getByRole("main");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Hẹn ở đâu?");
  await timelineLink(page).click();
  await expect(page).toHaveURL(/schedule|timeline/);
  await chat.click();
  await expect(composer).toHaveValue("Hẹn ở đâu?");
  for (const name of tools) {
    await openTripSection(page, name);
    await expect(main.getByRole("heading", { name, exact: true, level: 1 })).toBeVisible();
    if (name === "Documents") {
      await expect(main.getByRole("button", { name: "Add file" })).toBeEnabled();
      await expect(main.getByLabel("Add a private file")).toBeEnabled();
    } else {
      await expect(main.getByRole("button", { name: `Refresh ${name.toLowerCase()}` })).toBeEnabled();
    }
    if (touch) {
      await expect(menu).toHaveAttribute("aria-current", "true");
      await expect(switcher).toContainText(name);
      await menu.tap();
    }
    await expect((touch ? sheet : nav).getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
    if (touch) {
      await page.keyboard.press("Escape");
      await expect(menu).toBeFocused();
    }
    await page.goBack();
    await expect(chat).toHaveAttribute("aria-current", "page");
    await expect(sheet).toBeHidden();
    await expect(composer).toHaveValue("Hẹn ở đâu?");
  }

  await openTripSection(page, "Members");
  const leave = main.getByRole("button", { name: "Leave Trip", exact: true });
  await leave.scrollIntoViewIfNeeded();
  await expect(leave).toBeInViewport({ ratio: 1 });
  await expect(main.getByRole("button", { name: "Invite", exact: true })).toHaveCount(0);
  await page.goBack();
  await expect(chat).toHaveAttribute("aria-current", "page");
  await expect(leave).toHaveCount(0);
});
