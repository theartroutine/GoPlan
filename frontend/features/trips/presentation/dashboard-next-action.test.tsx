import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { DashboardAction } from "@/features/trips/domain/types";
import { DashboardContent } from "./dashboard-content";

const state = vi.hoisted(() => ({
  viewer: "one",
  query: "",
  list: vi.fn(),
  next: vi.fn(),
  notifications: [] as { id: string; notification_type: string; payload: Record<string, string> }[],
  notices: new Set<(message: Record<string, unknown>) => void>(),
}));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(state.query) }));
vi.mock("@/features/auth/application/auth-context", () => ({ useAuth: () => ({ user: { id: state.viewer } }) }));
vi.mock("@/features/notifications/application/notifications-context", () => ({ useNotifications: () => state }));
vi.mock("@/features/realtime/infrastructure/ws-manager", () => ({
  wsManager: {
    on: (_type: string, listener: (message: Record<string, unknown>) => void) => {
      state.notices.add(listener);
      return () => state.notices.delete(listener);
    },
    onStatusChange: () => () => {},
  },
}));
vi.mock("@/features/trips/infrastructure/trips-api", () => ({
  bffListTrips: state.list,
  bffDashboardAction: state.next,
}));

beforeEach(() => {
  vi.resetAllMocks();
  state.viewer = "one";
  state.query = "";
  state.notifications = [];
  state.list.mockResolvedValue({ results: [], next: null, previous: null });
});

it("opens the actual activity day in trip time across midnight UTC+7", async () => {
  const now = Date.UTC(2026, 11, 11, 17);
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    state.next.mockResolvedValue({
      kind: "activity", trip_id: "trip", trip_name: "Da Nang", title: "Pier",
      day_id: "day", activity_id: "boat", starts_at: "2026-12-11T17:10:00Z", timezone: "Asia/Ho_Chi_Minh",
    } satisfies DashboardAction);
    render(<DashboardContent />);
    const link = await screen.findByRole("link", { name: /View timeline/ });
    expect(link).toHaveAttribute("href", "/trips/trip/timeline?day=day&activity=boat");
    expect(link).toHaveTextContent(/Dec12.*Next start · 00:10 GMT\+7.*Pier.*Da Nang/);
  } finally {
    clock.mockRestore();
  }
});

it("keeps the list independent, drops late data across accounts and hides denied actions", async () => {
  const pending = Promise.withResolvers<DashboardAction>();
  state.next.mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ kind: "receipt", trip_name: "Island" })
    .mockRejectedValueOnce({ isAxiosError: true, response: { status: 403 } });
  const view = render(<DashboardContent />);
  expect(await screen.findByText("No trips yet.")).toBeVisible();
  state.viewer = "two";
  view.rerender(<DashboardContent />);
  expect(await screen.findByRole("link", { name: /Review payments/ })).toHaveAttribute("href", "/payments");
  expect(state.next.mock.calls[0][0].aborted).toBe(true);
  await act(async () => pending.resolve({ kind: "ongoing", trip_id: "old", trip_name: "Private", day_id: null }));
  expect(screen.queryByText("Private")).toBeNull();
  await act(async () => fireEvent(document, new Event("visibilitychange")));
  expect(screen.queryByText("Island")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.getByText("No trips yet.")).toBeVisible();
});

it("retries just the action, respects the day link and skips filtered home", async () => {
  state.next.mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ kind: "ongoing", trip_id: "live", trip_name: "Coast", day_id: "today" });
  const view = render(<DashboardContent />);
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("link", { name: /View today/ })).toHaveAttribute("href", "/trips/live/timeline?day=today");
  expect(state.list).toHaveBeenCalledOnce();
  for (const query of ["q=coast", "status=ONGOING"]) {
    state.query = query;
    view.rerender(<DashboardContent />);
    expect(await screen.findByText("No trips match your filters.")).toBeVisible();
    expect(screen.queryByText("Coast")).toBeNull();
  }
  expect(state.next).toHaveBeenCalledTimes(2);
});

it("removes a revoked preview before the access check finishes", async () => {
  state.next.mockResolvedValueOnce({ kind: "ongoing", trip_id: "a", trip_name: "Coast", day_id: null })
    .mockReturnValueOnce(new Promise(() => {}));
  const view = render(<DashboardContent />);
  expect(await screen.findByRole("link", { name: /View timeline/ })).toHaveAttribute("href", "/trips/a/timeline");
  const notification = { id: "removal", notification_type: "TRIP_MEMBER_REMOVED", payload: { trip_id: "a" } };
  // The provider adds the same live notice to its list.
  state.notifications = [notification];
  await act(async () => {
    for (const listener of state.notices) listener({ type: "notification", event: "created", notification });
    view.rerender(<DashboardContent />);
  });
  expect(screen.queryByText("Coast")).toBeNull();
  expect(state.next).toHaveBeenCalledTimes(2);
});

it("keeps an invitation open through unrelated history and refreshes the list only on acceptance", async () => {
  const invitation = { kind: "invitation", trip_name: "Island", invitation_id: "invite" };
  state.next.mockResolvedValueOnce(invitation).mockReturnValueOnce(new Promise(() => {})).mockResolvedValue(null);
  const view = render(<DashboardContent />);
  const trigger = await screen.findByRole("button", { name: /Open notifications/ });
  const notice = (id: string, status: string) => ({
    id, notification_type: "TRIP_INVITATION", payload: { invitation_id: id, invitation_status: status },
  });
  state.notifications = [
    notice("invite", "PENDING"), notice("old", "ACCEPTED"),
    { id: "cancel", notification_type: "TRIP_CANCELLED", payload: { trip_id: "other" } },
  ];
  view.rerender(<DashboardContent />);
  expect(trigger).toBeVisible();
  expect(state.list).toHaveBeenCalledOnce();
  state.notifications = [notice("invite", "ACCEPTED"), ...state.notifications.slice(1)];
  await act(async () => view.rerender(<DashboardContent />));
  expect(trigger).not.toBeInTheDocument();
  expect(state.list).toHaveBeenCalledTimes(2);
});
