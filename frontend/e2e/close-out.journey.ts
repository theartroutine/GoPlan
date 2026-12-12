import { expect, test, type Locator, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });

async function activate(target: Locator) {
  await expect(target).toBeEnabled();
  if (test.info().project.use.hasTouch) await target.tap();
  else await target.press("Enter");
}

async function openTrip(page: Page, kind: 0 | 1, role: "lead" | "guest") {
  const { name, use } = test.info().project;
  const address = (use.hasTouch ? 120 : 130) + kind * 2 + Number(role === "guest");
  await page.setExtraHTTPHeaders({ "X-Real-IP": `192.0.2.${address}` });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(`finish${kind}-${role}-${name}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("testpass123!");
  await activate(button(page, "Sign in"));
  const heading = page.getByRole("heading", { name: kind ? "River retreat" : "Hill retreat" });
  await activate(page.getByRole("link").filter({ has: heading }));
  await expect(heading).toBeVisible();
}

test("a captain can defer, review a concurrent task change and complete without recording a pending outlay",
  async ({ page, browser }) => {
    const guest = await browser.newPage();
    await openTrip(page, 0, "lead");
    await openTrip(guest, 0, "guest");
    await expect(button(guest, "Complete trip")).toHaveCount(0);
    await activate(link(guest, "Timeline"));
    await activate(button(guest, "Trip checklist"));
    const box = guest.getByRole("checkbox", { name: "Return keys" });
    await expect(box).toBeEnabled();

    const dialog = page.getByRole("alertdialog");
    await page.route("**/close-out", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
    await activate(button(page, "Complete trip"));
    await expect(dialog).toContainText("Could not verify");
    await expect(button(page, "Yes, complete")).toHaveCount(0);
    await activate(button(page, "Reload review"));
    await expect(dialog).toContainText("1 of 2 activities done");
    await expect(dialog).toContainText("1 of 2 tasks done");
    await expect(dialog).toContainText("1 pending proposal");
    await expect(dialog).toContainText("Pending invitations to cancel · 1");
    await expect(dialog).toContainText("No expenses to settle");
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await activate(button(page, "Not now"));
    await expect(dialog).toHaveCount(0);
    await activate(button(page, "Complete trip"));
    await expect(link(page, "View expenses")).toBeVisible();
    const release = Promise.withResolvers<void>();
    await page.route("**/api/trips/*/expenses", async (route) => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    await activate(link(page, "Review proposals"));
    await expect(page).toHaveURL(/expenses#proposals$/);
    await expect(page.getByRole("region", { name: "Expense proposals" })).toHaveCount(0);
    release.resolve();
    await expect(page.getByRole("region", { name: "Expense proposals" })).toBeFocused();
    await expect(page.getByRole("region", { name: "Expense proposals" })).toBeInViewport();
    await expect(page.getByText("Tea", { exact: true })).toBeVisible();
    await activate(link(page, "Overview"));
    await activate(button(page, "Complete trip"));
    await activate(link(page, "Checklist"));
    await expect(page.getByRole("region", { name: "Trip checklist" })).toContainText("1 of 2 done");
    await activate(link(page, "Overview"));
    await activate(button(page, "Complete trip"));
    await expect(dialog).toContainText("1 of 2 tasks done");

    if (test.info().project.use.hasTouch) await box.tap();
    else await box.press("Space");
    await expect(guest.getByRole("region", { name: "Trip checklist" })).toContainText("2 of 2 done");
    await activate(button(page, "Yes, complete"));
    await expect(dialog).toContainText("The trip changed");
    await expect(button(page, "Yes, complete")).toHaveCount(0);
    await activate(button(page, "Reload review"));
    await expect(dialog).toContainText("2 of 2 tasks done");
    await activate(button(page, "Yes, complete"));
    await expect(page.getByText("No expenses recorded.")).toBeVisible();
    await expect(button(page, "Complete trip")).toHaveCount(0);
    await activate(link(page, "View expenses"));
    await expect(page.getByText("Proposals are locked.", { exact: false })).toBeVisible();
    await expect(page.getByText("Tea", { exact: true })).toBeVisible();
    await expect(button(page, "Finalize settlement")).toHaveCount(0);
    await guest.reload();
    await activate(button(guest, "Trip checklist"));
    await expect(box).toBeDisabled();
    await guest.close();
  });

test("completion allows outstanding transfers, live confirmation and the final report", async ({ page, browser }) => {
  const guest = await browser.newPage();
  await openTrip(page, 1, "lead");
  await openTrip(guest, 1, "guest");
  await activate(button(page, "Complete trip"));
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(/70[.,]000.*still needs to be collected/);
  await expect(button(page, "Yes, complete")).toHaveCount(0);
  await activate(link(page, "Go to Expenses"));
  await expect(page).toHaveURL(/filter=missing/);
  await activate(button(page, "Open Ferry"));
  await activate(button(page, "Edit contribution for Minh Bay"));
  await page.getByLabel("Amount Minh Bay contributed").fill("80000");
  await activate(button(page, "Save contribution for Minh Bay"));
  await expect(page.getByText("No matching expenses found.")).toBeVisible();
  await activate(button(page, "Finalize settlement"));
  await activate(button(page, "Finalize"));
  await expect(button(page, "Reopen settlement")).toBeVisible();
  await activate(link(page, "Overview"));
  await activate(button(page, "Complete trip"));
  await expect(dialog).toContainText("Settlement finalized");
  await expect(dialog).toContainText("1 not sent");
  await expect(dialog).toContainText("Transfers can still be confirmed");
  await activate(button(page, "Yes, complete"));
  await expect(page.getByText(/0 of 1 transfer received/)).toBeVisible();
  await guest.reload();
  await expect(guest.getByText(/0 of 1 transfer received/)).toBeVisible();
  // Observe the sent transition on the recipient's open dashboard. Navigating
  // mid-payment can put a refresh between the enabled check and the key press.
  await activate(link(page, "View expenses"));
  await expect(page.getByText("Not sent", { exact: true })).toBeVisible();
  await expect(button(page, "I received it")).toHaveCount(0);
  await activate(link(guest, "View expenses"));
  await activate(button(guest, "I sent it"));
  await activate(button(guest, "Confirm"));
  await expect(guest.getByText("Sent", { exact: true })).toBeVisible();
  await expect(page.getByText("Sent", { exact: true })).toBeVisible();
  await activate(button(page, "I received it"));
  await expect(dialog).toContainText("Confirm transfer received?");
  await activate(button(page, "Confirm"));
  await expect(page.getByText("Received", { exact: true })).toBeVisible();
  await activate(link(page, "Overview"));
  await expect(page.getByText(/1 of 1 transfer received/)).toBeVisible();
  await expect(link(page, "Open Memories")).toBeVisible();
  await activate(link(page, "Expense report"));
  await expect(page.getByRole("region", { name: "Settlement progress" })).toContainText("1 of 1 received");
  await guest.close();
});
