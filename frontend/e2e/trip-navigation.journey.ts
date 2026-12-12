import { expect, test } from "@playwright/test";

test("all trip sections and Leave stay in view when switching to Chat", async ({ page }, info) => {
  const touch = info.project.use.hasTouch;
  await page.setExtraHTTPHeaders({ "X-Real-IP": touch ? "192.0.2.52" : "192.0.2.51" });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`taxi2-${info.project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const heading = page.getByRole("heading", { name: "Taxi weekend", exact: true });
  await page.getByRole("link").filter({ has: heading }).click();

  const nav = page.getByRole("navigation", { name: "Trip", exact: true });
  const links = nav.getByRole("link");
  const leave = nav.getByRole("button", { name: "Leave Trip" });
  const chat = nav.getByRole("link", { name: "Chat" });
  await expect(links).toHaveCount(7);
  for (const link of await links.all()) {
    await expect(link).toBeInViewport({ ratio: 1 });
  }
  await expect(leave).toBeInViewport({ ratio: 1 });

  if (touch) await chat.tap();
  else await chat.press("Enter");
  await expect(chat).toHaveAttribute("aria-current", "page");
  await page.reload();
  await expect(chat).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "Overview" })).toBeInViewport({ ratio: 1 });
  await expect(leave).toBeInViewport({ ratio: 1 });
  await chat.focus();
  await page.keyboard.press("Tab");
  await expect(leave).toBeFocused();
});
