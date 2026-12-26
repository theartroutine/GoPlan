import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { NotificationsProvider, useNotifications } from "@/features/notifications/application/notifications-context";
import type { DashboardAction, TripListItem, TripListResponse } from "@/features/trips/domain/types";
import { DashboardContent } from "./dashboard-content";

const state = vi.hoisted(() => ({
  viewer: "one",
  query: "",
  list: vi.fn(),
  next: vi.fn(),
  history: vi.fn(),
  notices: new Set<(message: Record<string, unknown>) => void>(),
  statuses: new Set<(status: string) => void>(),
}));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(state.query) }));
vi.mock("@/features/auth/application/auth-context", () => ({ useAuth: () => ({ user: { id: state.viewer } }) }));
vi.mock("@/features/notifications/infrastructure/notifications-api", () => ({
  bffUnreadCount: async () => ({ unread_count: 0 }),
  bffNotificationsList: state.history,
}));
vi.mock("@/features/trips/infrastructure/trips-api", () => ({
  bffListTrips: state.list,
  bffDashboardAction: state.next,
}));
vi.mock("@/features/realtime/infrastructure/ws-manager", () => ({
  wsManager: {
    getStatus: () => "connected",
    on: (type: string, listener: (message: Record<string, unknown>) => void) => {
      if (type === "notification") state.notices.add(listener);
      return () => state.notices.delete(listener);
    },
    onStatusChange: (listener: (status: string) => void) => {
      state.statuses.add(listener);
      return () => state.statuses.delete(listener);
    },
  },
}));

function trip(id: string, fields: Partial<TripListItem> = {}): TripListItem {
  return {
    id, name: `Trip ${id}`, destination: `Town ${id}`, cover_image_url: "",
    start_date: "2026-06-01", end_date: "2026-06-05", status: "PLANNING",
    currency_code: "VND", budget_estimate: "5000000.00", member_count: 4, my_role: "MEMBER", ...fields,
  };
}

const page = (ids: string[], next: string | null = null): TripListResponse =>
  ({ results: ids.map((id) => trip(id)), next, previous: null });

const notice = (type: string, tripId: string) => ({
  id: `${type}-${tripId}`, notification_type: type, actor: null, is_read: false, read_at: null,
  created_at: "2026-05-01T00:00:00Z", payload: { trip_id: tripId, trip_name: `Trip ${tripId}` },
});

function emit(type: string, tripId: string) {
  for (const listener of [...state.notices]) {
    listener({ type: "notification", event: "created", notification: notice(type, tripId) });
  }
}

const receive = (type: string, tripId: string) => act(async () => emit(type, tripId));

const connect = () => act(async () => { for (const listener of [...state.statuses]) listener("connected"); });

function OpenHistory() {
  const { fetchNotifications, notifications } = useNotifications();
  return <button onClick={() => void fetchNotifications()}>History {notifications.length}</button>;
}

const dashboard = () => <NotificationsProvider><OpenHistory /><DashboardContent /></NotificationsProvider>;
const row = (id: string) => screen.queryByRole("link", { name: new RegExp(`Planning Trip ${id} `) });

beforeEach(() => {
  vi.resetAllMocks();
  state.viewer = "one";
  state.query = "";
  state.notices.clear();
  state.statuses.clear();
  state.next.mockResolvedValue(null);
});

it("skips unchanged cards across friend notifications and pagination but promotes the new first cover", async () => {
  const readName = vi.fn(() => "Trip a");
  const first = { ...trip("a"), get name() { return readName(); } };
  state.list.mockResolvedValueOnce({ ...page([], "two"), results: [first] })
    .mockResolvedValueOnce(page(["b"]))
    .mockReturnValue(new Promise(() => {}));
  render(dashboard());
  const more = await screen.findByRole("button", { name: "Load more trips" });
  expect(readName).toHaveBeenCalled();
  readName.mockClear();

  await receive("FRIEND_REQUEST", "friend");
  expect(screen.getByRole("button", { name: "History 1" })).toBeVisible();
  fireEvent.click(more);
  const cover = (await screen.findByRole("link", { name: /Trip b/ })).querySelector("img");
  expect(readName).not.toHaveBeenCalled();
  expect(cover).not.toHaveAttribute("fetchpriority", "high");

  // The remaining trip object stays the same until the access refresh resolves.
  await receive("TRIP_MEMBER_REMOVED", "a");
  expect(row("a")).toBeNull();
  expect(cover).toHaveAttribute("loading", "eager");
  expect(cover).toHaveAttribute("fetchpriority", "high");
});

it("drops a removed trip at once, discards its late page and keeps filters, pages and focus", async () => {
  state.query = "status=PLANNING&q=Trip";
  const late = Promise.withResolvers<TripListResponse>();
  const fresh = Promise.withResolvers<TripListResponse>();
  state.list.mockResolvedValueOnce(page(["a", "b", "c"], "two"))
    .mockReturnValueOnce(late.promise)
    .mockReturnValueOnce(fresh.promise)
    .mockResolvedValueOnce(page(["d"]));
  render(dashboard());
  fireEvent.click(await screen.findByRole("button", { name: "Load more trips" }));
  row("b")!.focus();

  await receive("TRIP_MEMBER_REMOVED", "b");
  expect(screen.queryByText("Town b")).toBeNull();
  expect(row("c")).toHaveFocus();
  expect(state.list.mock.calls[1][1].aborted).toBe(true);
  await act(async () => late.resolve(page(["b", "d"])));
  expect(row("b")).toBeNull();

  await act(async () => fresh.resolve(page(["a", "c"], "two-b")));
  await waitFor(() => expect(row("d")).toBeVisible());
  expect(screen.getAllByRole("link", { name: /Planning Trip/ })).toHaveLength(3);
  expect(row("c")).toHaveFocus();
  expect(state.list.mock.calls.slice(2).map(([params]) => params)).toEqual([
    { status: "PLANNING", q: "Trip" },
    { status: "PLANNING", q: "Trip", cursor: "two-b" },
  ]);
});

it("ignores reads that finish right behind the removal, before the next render", async () => {
  const list = Promise.withResolvers<TripListResponse>();
  const next = Promise.withResolvers<DashboardAction>();
  state.list.mockReturnValueOnce(list.promise).mockReturnValue(new Promise(() => {}));
  state.next.mockReturnValueOnce(next.promise).mockReturnValue(new Promise(() => {}));
  render(dashboard());
  await act(async () => {
    emit("TRIP_MEMBER_REMOVED", "a");
    list.resolve(page(["a"]));
    next.resolve({ kind: "ongoing", trip_id: "a", trip_name: "Trip a", day_id: null });
    await Promise.all([list.promise, next.promise]);
  });
  expect(screen.queryByText("Trip a")).toBeNull();
});

it("moves focus to the remaining action when the only trip is removed", async () => {
  state.query = "q=Trip";
  state.list.mockResolvedValueOnce(page(["a"])).mockResolvedValue(page([]));
  render(dashboard());
  (await screen.findByRole("link", { name: /Trip a/ })).focus();
  await receive("TRIP_MEMBER_REMOVED", "a");
  expect(await screen.findByText("No trips match your filters.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Reset filters" })).toHaveFocus();
});

it("shows a rejoined trip again and ignores its old notice in history", async () => {
  state.list.mockResolvedValueOnce(page(["a"])).mockResolvedValueOnce(page([])).mockResolvedValue(page(["a"]));
  state.next.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce({
    kind: "planning", trip_id: "a", trip_name: "Trip a", start_date: "2026-06-01",
  }).mockReturnValue(new Promise(() => {}));
  state.history.mockResolvedValue({
    results: [notice("TRIP_MEMBER_REMOVED", "a"), notice("TRIP_MEMBER_REMOVED", "z")], next_cursor: null, previous_cursor: null,
  });
  const view = render(dashboard());
  await waitFor(() => expect(row("a")).toBeVisible());
  await receive("TRIP_MEMBER_REMOVED", "a");
  expect(await screen.findByText("No trips yet.")).toBeVisible();

  // An authorized read after rejoining outranks the removal seen earlier.
  await connect();
  expect(row("a")).toBeVisible();
  expect(screen.getByRole("link", { name: /Planning · 2026/ })).toBeVisible();
  view.unmount();

  state.next.mockReset().mockResolvedValueOnce({
    kind: "planning", trip_id: "a", trip_name: "Trip a", start_date: "2026-06-01",
  }).mockReturnValue(new Promise(() => {}));
  render(dashboard());
  await screen.findByRole("link", { name: /Planning · 2026/ });
  fireEvent.click(screen.getByRole("button", { name: "History 0" }));
  await screen.findByRole("button", { name: "History 2" });
  expect(row("a")).toBeVisible();
  expect(screen.getByRole("link", { name: /Planning · 2026/ })).toBeVisible();
});

it("keeps a cancelled trip listed with its current status but retires its next action", async () => {
  state.list.mockResolvedValueOnce(page(["a"]))
    .mockResolvedValue({ ...page([]), results: [trip("a", { status: "CANCELLED" })] });
  state.next.mockResolvedValueOnce({ kind: "ongoing", trip_id: "a", trip_name: "Trip a", day_id: null })
    .mockReturnValue(new Promise(() => {}));
  render(dashboard());
  await screen.findByRole("link", { name: /Ongoing trip/ });
  await receive("TRIP_CANCELLED", "a");
  expect(screen.queryByRole("link", { name: /Ongoing trip/ })).toBeNull();
  expect(await screen.findByRole("link", { name: /Cancelled Trip a Town a/ })).toBeVisible();
});

it("recovers a missed removal after reconnecting, through temporary failures, without a request per card", async () => {
  state.list.mockResolvedValueOnce(page(["a", "b"], "two")).mockResolvedValueOnce(page(["c"]));
  state.next.mockResolvedValue({ kind: "receipt", trip_name: "Former trip" });
  render(dashboard());
  fireEvent.click(await screen.findByRole("button", { name: "Load more trips" }));
  await waitFor(() => expect(row("c")).toBeVisible());

  state.list.mockReset().mockRejectedValue(new Error("offline"));
  await connect();
  const retry = await screen.findByRole("button", { name: "Try again" }, { timeout: 2000 });
  expect(state.list).toHaveBeenCalledTimes(3);
  expect(row("a")).toBeVisible();

  state.list.mockReset().mockResolvedValueOnce(page(["a"], "two")).mockResolvedValueOnce(page(["c"]));
  fireEvent.click(retry);
  await waitFor(() => expect(row("b")).toBeNull());
  expect(row("c")).toBeVisible();
  expect(state.list.mock.calls.map(([params]) => params.cursor)).toEqual([undefined, "two"]);
  expect(screen.queryByRole("alert")).toBeNull();
  // Personal payments of former members do not depend on trip access.
  expect(screen.getByRole("link", { name: /Review payments/ })).toHaveAttribute("href", "/payments");
});

it("reads the list again on return and clears it when access is denied", async () => {
  state.list.mockResolvedValueOnce(page(["a", "b"])).mockResolvedValueOnce(page(["b"]))
    .mockRejectedValue({ isAxiosError: true, response: { status: 403 } });
  render(dashboard());
  await waitFor(() => expect(row("a")).toBeVisible());
  await act(async () => { fireEvent(document, new Event("visibilitychange")); });
  expect(row("a")).toBeNull();
  expect(row("b")).toBeVisible();
  await act(async () => { fireEvent(document, new Event("visibilitychange")); });
  expect(row("b")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("Trips unavailable");
});

it("ignores a recovery read that finishes after switching accounts", async () => {
  const old = Promise.withResolvers<TripListResponse>();
  state.list.mockResolvedValueOnce(page(["a"])).mockReturnValueOnce(old.promise).mockResolvedValue(page(["z"]));
  const view = render(dashboard());
  await waitFor(() => expect(row("a")).toBeVisible());
  await connect();
  state.viewer = "two";
  view.rerender(dashboard());
  expect(row("a")).toBeNull();
  await act(async () => old.resolve(page(["a", "b"])));
  expect(row("z")).toBeVisible();
  expect(screen.getAllByRole("link", { name: /Planning Trip/ })).toHaveLength(1);
});
