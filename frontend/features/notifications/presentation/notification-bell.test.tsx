import { StrictMode } from "react";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { canOpenPush } from "@/features/notifications/application/web-push";
import { NotificationBell } from "./notification-bell";

const fetchNotifications = vi.fn();
vi.mock("@/features/notifications/application/notifications-context", () => ({
  useNotifications: () => ({ unreadCount: 1, fetchNotifications }),
}));
vi.mock("@/features/notifications/application/web-push", () => ({
  canOpenPush: vi.fn(),
}));
vi.mock("./notification-dropdown", () => ({
  NotificationDropdown: () => <h2>Inbox</h2>,
}));

it("consumes a push click once even when React replays mount effects", async () => {
  history.replaceState(null, "", "/#notifications");
  vi.mocked(canOpenPush).mockResolvedValue(true);
  render(<StrictMode><NotificationBell /></StrictMode>);
  expect(await screen.findByText("Inbox")).toBeVisible();
  expect(screen.getByRole("button", { name: "Notifications" })).toHaveAccessibleDescription("1 unread");
  expect(canOpenPush).toHaveBeenCalledOnce();
  expect(fetchNotifications).toHaveBeenCalledOnce();
  expect(location.hash).toBe("");
});
