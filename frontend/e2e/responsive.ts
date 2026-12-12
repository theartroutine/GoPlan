import { expect, type Page } from "@playwright/test";

export async function checkMemberActions(captain: Page, guest: Page, touch: boolean) {
  // The invitation was accepted in the other session.
  await captain.reload();
  const remove = captain.getByRole("button", { name: "Remove Sam Hill" });
  await expect(remove).toBeVisible();
  await expect(guest.getByRole("main").getByRole("button", { name: /^Remove / })).toHaveCount(0);
  if (!touch) {
    await remove.hover();
    await expect(remove).toHaveCSS("opacity", "1");
    return;
  }

  // Playwright considers fully transparent buttons visible and can tap them.
  await expect(remove).toHaveCSS("opacity", "1");
  await remove.tap();
  const dialog = captain.getByRole("alertdialog");
  await expect(dialog).toContainText("Remove Sam Hill?");
  await dialog.getByRole("button", { name: "Cancel" }).tap();
  await expect(dialog).toBeHidden();

  await guest.getByRole("button", { name: "Leave Trip" }).tap();
  for (const name of ["Yes, leave", "Cancel"]) {
    await expect(guest.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  await guest.getByRole("button", { name: "Cancel", exact: true }).tap();
  await expect(guest.getByRole("button", { name: "Leave Trip" })).toBeVisible();
}

export async function checkShortComposer(page: Page) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Expected a fixed test viewport");
  const input = page.getByRole("textbox", { name: "Message" });
  await input.tap();
  // Simulate reduced layout height, not an OS keyboard.
  await page.setViewportSize({ width: viewport.width, height: 320 });
  await input.fill("Long draft\n".repeat(14));
  await expect(page.getByRole("button", { name: "Send message" })).toBeInViewport({ ratio: 1 });
  await input.fill("");
  await page.setViewportSize(viewport);
}
