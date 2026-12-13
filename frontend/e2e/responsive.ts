import { expect, test, type Page } from "@playwright/test";

export const tripNav = (page: Page) => page.getByRole("navigation", { name: "Trip", exact: true });
export const timelineLink = (page: Page) =>
  tripNav(page).getByRole("link", { name: test.info().project.use.hasTouch ? "Timeline" : "Schedule", exact: true });
export const tripMenu = (page: Page) => page.getByRole("dialog", { name: "Trip menu", exact: true });
export const manageTrip = (page: Page) => page.getByRole("button", { name: "Manage trip", exact: true });

export async function openTripActions(page: Page) {
  // A dialog may return to the phone disclosure or the desktop popover.
  const trigger = manageTrip(page);
  if (await trigger.getAttribute("aria-expanded") === "false") {
    if (test.info().project.use.hasTouch) await trigger.tap();
    else await trigger.press("Enter");
  }
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
}

type TripSection = "Members" | "Polls" | "Checklist" | "Documents" | "Photos" | "Memories";

export async function openTripSection(page: Page, name: TripSection) {
  const nav = tripNav(page);
  if (test.info().project.use.hasTouch) {
    await nav.getByRole("button", { name: "Menu", exact: true }).tap();
    await tripMenu(page).getByRole("link", { name, exact: true }).tap();
    await expect(tripMenu(page)).toBeHidden();
  } else {
    await nav.getByRole("link", { name, exact: true }).press("Enter");
  }
  await expect(page).toHaveURL(new RegExp(`/trips/[^/]+/${name.toLowerCase()}$`));
}

export async function logOutFromTrip(page: Page) {
  if (test.info().project.use.hasTouch) {
    await page.getByRole("link", { name: /^(My trips|Back to dashboard)$/ }).tap();
    await page.getByRole("button", { name: "Open sidebar" }).tap();
    await page.getByRole("button", { name: "Log out" }).tap();
  } else {
    await page.getByRole("button", { name: "Account", exact: true }).press("Enter");
    await page.getByRole("dialog", { name: "Account" }).getByRole("button", { name: "Log out" }).press("Enter");
  }
}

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
