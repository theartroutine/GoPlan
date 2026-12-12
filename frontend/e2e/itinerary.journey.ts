import { expect, test, type Locator } from "@playwright/test";

test("chat advises first and only moves the visit after captain confirmation", async ({ page }, info) => {
  const phone = info.project.use.hasTouch;
  const activate = (target: Locator) => phone ? target.tap() : target.click();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const send = async (text: string) => {
    await page.getByRole("textbox", { name: "Message" }).fill(`@GoPlanAI ${text}`);
    await activate(button("Send message"));
  };
  await page.setExtraHTTPHeaders({ "X-Real-IP": phone ? "192.0.2.181" : "192.0.2.180" });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`route-${info.project.name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button("Sign in"));
  const heading = page.getByRole("heading", { name: "Harbor stops", exact: true });
  await activate(page.getByRole("link").filter({ has: heading }));
  await activate(page.getByRole("link", { name: "Chat", exact: true }));

  await send("Tối ưu lịch ngày 1 để tránh trùng giờ");
  const advice = page.getByText(/trùng giờ 15 phút/);
  await expect(advice).toBeInViewport();
  await expect(advice).toContainText("09:45-10:45 → 10:15-11:15");
  await expect(button("Confirm")).toHaveCount(0);
  await send("Apply optimization for day 1");
  await expect(page.getByText(/captain must confirm/)).toBeVisible();
  await activate(button("Confirm"));
  await expect(page.getByRole("img", { name: "Confirmed" })).toBeVisible();

  await activate(page.getByRole("link", { name: "Timeline", exact: true }));
  await activate(page.getByRole("link", { name: "Open day", exact: true }));
  await activate(button("Edit Harbor walk"));
  await expect(page.getByLabel("Start time")).toHaveValue("10:15");
  await expect(page.getByLabel("End time")).toHaveValue("11:15");
});
