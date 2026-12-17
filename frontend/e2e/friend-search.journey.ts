import { expect, test, type Locator } from "@playwright/test";

const HINT = "Use 3 to 24 letters (a-z), then # and six letters or digits, like minh#ABC123.";

test("friend search only spends the hourly quota on complete tags", async ({ page }, info) => {
  const touch = info.project.use.hasTouch;
  const device = info.project.name;
  const code = touch ? "100" : "000";
  await page.setExtraHTTPHeaders({ "X-Real-IP": touch ? "192.0.2.92" : "192.0.2.91" });
  const activate = (target: Locator) => touch ? target.tap() : target.click();
  const searches: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/friends/search") searches.push(url.searchParams.get("q") ?? "");
  });

  await page.goto("/friends/add");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email", { exact: true }).fill(`seeker-${device}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(page.getByRole("button", { name: "Sign in", exact: true }));
  await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
  await page.goto("/friends/add");

  const field = page.getByLabel("Friend tag");
  const search = page.getByRole("button", { name: "Search" });
  const alert = page.getByRole("main").getByRole("alert");
  await activate(field);
  await field.pressSequentially("wand", { delay: 120 });
  await page.waitForTimeout(600);
  expect(searches).toEqual([]);
  await expect(alert).toBeHidden();
  await expect(field).not.toHaveAttribute("aria-invalid", "true");

  await field.press("Enter");
  await expect(alert).toHaveText(HINT);
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await field.pressSequentially("erer#wn", { delay: 120 });
  await expect(alert).toBeHidden();
  await activate(search);
  await expect(alert).toHaveText(HINT);
  await page.screenshot({ path: info.outputPath("hint.png") });
  await page.waitForTimeout(600);
  expect(searches).toEqual([]);

  // A paste with spaces and mixed case is normalized like the API does.
  await field.fill(` Wanderer # wnd${code} `);
  const match = page.getByRole("group", { name: "Mai Ford" });
  await expect(match).toBeVisible();
  await expect(match.getByRole("button", { name: "Send request" })).toBeVisible();
  await expect(alert).toBeHidden();
  expect(searches).toEqual([`wanderer#WND${code}`]);
  await page.screenshot({ path: info.outputPath("found.png") });

  // Editing only whitespace keeps the result and spends no extra request.
  await field.press("End");
  await field.pressSequentially("  ", { delay: 50 });
  await field.press("Enter");
  await page.waitForTimeout(600);
  await expect(match).toBeVisible();
  expect(searches).toHaveLength(1);

  await field.fill("nobody#ZZZ999");
  await expect(page.getByRole("status")).toHaveText("No user found with that friend tag.");
  expect(searches).toHaveLength(2);

  await page.route("**/api/friends/search?*", (route) => route.abort("internetdisconnected"));
  await field.fill(`wanderer#WND${code}`);
  await expect(alert).toHaveText("Search failed. Please try again.");
  await expect(field).not.toHaveAttribute("aria-invalid", "true");
  await page.waitForTimeout(600);
  expect(searches).toHaveLength(3);
  await page.unroute("**/api/friends/search?*");
  await activate(search);
  await expect(match).toBeVisible();
  expect(searches).toHaveLength(4);

  await page.route("**/api/friends/search?*", (route) => route.fulfill({
    status: 429, contentType: "application/json", body: JSON.stringify({ detail: "Request was throttled." }),
  }));
  await field.fill("nobody#ZZZ998");
  await expect(alert).toHaveText("Too many searches. Please wait before retrying.");
  await page.waitForTimeout(600);
  expect(searches).toHaveLength(5);
  await page.screenshot({ path: info.outputPath("throttled.png") });
});
