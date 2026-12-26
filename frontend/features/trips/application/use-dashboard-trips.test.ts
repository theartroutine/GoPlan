import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { tokenManager } from "@/features/auth/infrastructure/token-manager";
import { wsManager } from "@/features/realtime/infrastructure/ws-manager";
import type { TripListResponse } from "@/features/trips/domain/types";
import { bffListTrips } from "@/features/trips/infrastructure/trips-api";
import { useDashboardTrips } from "./use-dashboard-trips";

vi.mock("@/features/trips/infrastructure/trips-api", () => ({ bffListTrips: vi.fn() }));

const list = vi.mocked(bffListTrips);
const cursors = () => list.mock.calls.map(([params]) => params?.cursor);
const page = (id: string, next: string | null = null): TripListResponse => ({
  results: [{
    id, name: id, destination: "Town", cover_image_url: "", status: "PLANNING",
    start_date: "2026-06-01", end_date: "2026-06-05", currency_code: "VND",
    budget_estimate: null, member_count: 4, my_role: "MEMBER",
  }],
  next, previous: null,
});
const refresh = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(wsManager, "getStatus").mockReturnValue("connected");
  tokenManager.set("initial");
});

afterEach(() => {
  vi.restoreAllMocks();
  list.mockReset();
  tokenManager.clear();
  vi.useRealTimers();
});

async function loaded(pages = 2) {
  list.mockImplementation(async ({ cursor } = {}) => {
    const n = Number(cursor ?? 1);
    return page(`old-${n}`, String(n + 1));
  });
  const view = renderHook(() => useDashboardTrips("PLANNING", "Group"));
  await act(async () => {});
  for (let n = 2; n <= pages; n++) {
    await act(async () => view.result.current.loadPage());
  }
  list.mockReset();
  return view;
}

it("recovers two last-page failures within a fresh 30/minute list budget and commits once", async () => {
  const { result } = await loaded(16);
  const original = result.current.trips;
  let attempts = 0;
  list.mockImplementation(async ({ cursor } = {}) => {
    if (list.mock.calls.length > 30) throw { response: { status: 429 } };
    const n = Number(cursor ?? 1);
    if (n === 16 && ++attempts === 1) throw new Error("offline");
    if (n === 16 && attempts === 2) throw { response: { status: 503 } };
    return page(`new-${n}`, n < 16 ? String(n + 1) : null);
  });

  await refresh();
  expect(result.current.trips).toBe(original);
  expect(list).toHaveBeenCalledTimes(16);
  await advance(150);
  expect(result.current.trips).toBe(original);
  expect(list).toHaveBeenCalledTimes(17);
  await advance(400);
  expect(cursors()).toEqual([undefined, ...Array.from({ length: 15 }, (_, i) => String(i + 2)), "16", "16"]);
  expect(result.current.trips.map(({ id }) => id)).toEqual(Array.from({ length: 16 }, (_, i) => `new-${i + 1}`));
  expect(result.current.hasMore).toBe(false);
  expect(result.current.error).toBeNull();
});

it("shares the retry budget across pages and discards the failed refresh before manual retry", async () => {
  const { result } = await loaded(3);
  const original = result.current.trips;
  list.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(page("partial", "second"))
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(page("partial-2", "third"))
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValue(page("fresh"));
  await refresh();
  await advance(2000);
  expect(cursors()).toEqual([undefined, undefined, "second", "second", "third"]);
  expect(result.current.error).toBe("Failed to load trips.");
  expect(result.current.trips).toBe(original);
  await act(async () => result.current.loadPage());
  expect(cursors().at(-1)).toBeUndefined();
  expect(result.current.trips).toEqual(page("fresh").results);
});

it("rechecks earlier pages after soft auth failure even when the session version is unchanged", async () => {
  const { result } = await loaded();
  list.mockResolvedValueOnce(page("partial", "second"))
    .mockRejectedValueOnce({ response: { status: 401, data: { code: "refresh_auth_soft_failed" } } })
    .mockResolvedValueOnce(page("fresh", "replacement")).mockResolvedValueOnce(page("last"));
  await refresh();
  await advance(150);
  expect(cursors()).toEqual([undefined, "second", undefined, "replacement"]);
  expect(result.current.trips.map(({ id }) => id)).toEqual(["fresh", "last"]);
});

it("cancels a pending retry when a newer refresh invalidates the list", async () => {
  const { result } = await loaded();
  list.mockResolvedValueOnce(page("partial", "second")).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(page("fresh"));
  await refresh();
  const signal = list.mock.calls[1][1];
  await refresh();
  await advance(1000);
  expect(signal?.aborted).toBe(true);
  expect(cursors()).toEqual([undefined, "second", undefined]);
  expect(result.current.trips).toEqual(page("fresh").results);
});

it.each(["socket", "browser"])("rechecks earlier pages after losing the %s connection during backoff", async (loss) => {
  const { result } = await loaded();
  list.mockResolvedValueOnce(page("removed", "second")).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(page("added", "new-cursor")).mockResolvedValueOnce(page("last"));
  await refresh();
  if (loss === "socket") vi.mocked(wsManager.getStatus).mockReturnValue("reconnecting");
  else window.dispatchEvent(new Event("offline"));
  await advance(150);
  expect(cursors()).toEqual([undefined, "second", undefined, "new-cursor"]);
  expect(result.current.trips.map(({ id }) => id)).toEqual(["added", "last"]);
});

it("discards a resumed page if the socket drops in flight and spends only the remaining retry", async () => {
  const { result } = await loaded();
  const original = result.current.trips;
  const pending = Promise.withResolvers<TripListResponse>();
  list.mockResolvedValueOnce(page("removed", "second")).mockRejectedValueOnce(new Error("offline"))
    .mockReturnValueOnce(pending.promise).mockResolvedValueOnce(page("fresh"));
  await refresh();
  await advance(150);
  vi.mocked(wsManager.getStatus).mockReturnValue("disconnected");
  await act(async () => pending.resolve(page("late")));
  expect(result.current.trips).toBe(original);
  await advance(400);
  expect(cursors()).toEqual([undefined, "second", "second", undefined]);
  expect(result.current.trips).toEqual(page("fresh").results);
});

it("starts over for a replaced session during backoff and ignores late responses after logout", async () => {
  const { result } = await loaded();
  const pending = Promise.withResolvers<TripListResponse>();
  list.mockResolvedValueOnce(page("partial", "second")).mockRejectedValueOnce(new Error("offline"))
    .mockReturnValueOnce(pending.promise);
  await refresh();
  tokenManager.set("replacement");
  await advance(150);
  expect(list.mock.calls[1][1]?.aborted).toBe(true);
  expect(cursors()).toEqual([undefined, "second", undefined]);
  expect(result.current.trips).toEqual([]);
  tokenManager.clear();
  await act(async () => pending.resolve(page("late")));
  expect(result.current.trips).toEqual([]);
  expect(result.current.unavailable).toBe(true);
  expect(list).toHaveBeenCalledTimes(3);
});

it("keeps a same-session access token renewal separate from a session replacement", async () => {
  const { result } = await loaded();
  list.mockResolvedValueOnce(page("first", "second")).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(page("last"));
  await refresh();
  tokenManager.refresh("renewed", tokenManager.version());
  await advance(150);
  expect(cursors()).toEqual([undefined, "second", "second"]);
  expect(result.current.trips.map(({ id }) => id)).toEqual(["first", "last"]);
});

it.each([403, 429])("stops on a %i during recovery without revealing partial pages", async (status) => {
  const { result } = await loaded();
  const original = result.current.trips;
  list.mockResolvedValueOnce(page("partial", "second")).mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValue({ response: { status } });
  await refresh();
  await advance(1000);
  expect(cursors()).toEqual([undefined, "second", "second"]);
  expect(result.current.trips).toEqual(status === 403 ? [] : original);
  expect(result.current.unavailable).toBe(status === 403);
  expect(result.current.error).toContain(status === 403 ? "Trips unavailable" : "Too many requests");
});

it("leaves a failed Load more request for manual retry at the same cursor", async () => {
  const { result } = await loaded();
  list.mockRejectedValueOnce({ response: { status: 503 } }).mockResolvedValueOnce(page("last"));
  await act(async () => result.current.loadPage());
  await advance(1000);
  expect(cursors()).toEqual(["3"]);
  expect(result.current.error).toBe("Failed to load trips.");
  await act(async () => result.current.loadPage());
  expect(cursors()).toEqual(["3", "3"]);
  expect(result.current.trips.map(({ id }) => id)).toEqual(["old-1", "old-2", "last"]);
});
