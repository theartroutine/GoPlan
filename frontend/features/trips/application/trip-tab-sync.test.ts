import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { wsManager } from "@/features/realtime/infrastructure/ws-manager";
import { TripTabRead } from "./trip-tab-read";
import { subscribeTripTabs } from "./trip-tab-sync";

function subscriber() {
  return { result: vi.fn(), refreshing: vi.fn(), failed: vi.fn() };
}

describe("trip tab synchronization", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("only asks for one subscription during React's mount replay", async () => {
    const send = vi.spyOn(wsManager, "send").mockReturnValue(true);
    const first = subscribeTripTabs("one", vi.fn(), vi.fn(), vi.fn());
    first();
    const stop = subscribeTripTabs("one", vi.fn(), vi.fn(), vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls).toEqual([[{ type: "trip.subscribe", trip_id: "one" }]]);
    stop();
  });

  it("joins on the shared socket, reconciles after each join and detaches the old trip", async () => {
    const send = vi.spyOn(wsManager, "send").mockReturnValue(true);
    const status = vi.spyOn(wsManager, "onStatusChange");
    const on = vi.spyOn(wsManager, "on");
    const refresh = vi.fn();
    const deny = vi.fn();
    const joined = vi.fn();
    const stop = subscribeTripTabs("one", refresh, deny, joined);
    const emit = (type: string, trip_id: string, domain?: string) => {
      const listener = on.mock.calls.find(([event]) => type === event)?.[1];
      if (!listener) throw Error("Missing listener");
      listener({ type, trip_id, domain });
    };

    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledWith({ type: "trip.subscribe", trip_id: "one" });
    emit("trip.invalidated", "one", "chat");
    emit("trip.invalidated", "two", "timeline");
    emit("trip.denied", "two");
    expect(deny).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    emit("trip.invalidated", "one", "expenses");
    expect(refresh.mock.calls).toEqual([["expenses"]]);
    emit("trip.subscribed", "one");
    expect(joined).toHaveBeenCalledOnce();
    status.mock.calls[0][0]("connected");
    expect(send).toHaveBeenCalledTimes(2);
    emit("trip.subscribed", "one");
    expect(refresh.mock.calls).toEqual([["expenses"], ["all"]]);
    for (const domain of ["timeline", "trip", "polls", "checklist", "documents"]) {
      emit("trip.invalidated", "one", domain);
      expect(refresh).toHaveBeenLastCalledWith(domain);
      emit("trip.invalidated", "two", domain);
    }
    expect(refresh).toHaveBeenCalledTimes(7);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(refresh).toHaveBeenLastCalledWith("all");
    emit("trip.denied", "one");
    expect(deny).toHaveBeenCalledOnce();
    stop();
    expect(send).toHaveBeenLastCalledWith({ type: "trip.unsubscribe", trip_id: "one" });
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(300_000);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("does not refetch every tab when a renewal on a healthy socket is acknowledged", async () => {
    const send = vi.spyOn(wsManager, "send").mockReturnValue(true);
    const status = vi.spyOn(wsManager, "onStatusChange");
    const on = vi.spyOn(wsManager, "on");
    const refresh = vi.fn();
    const joined = vi.fn();
    const stop = subscribeTripTabs("one", refresh, vi.fn(), joined);
    const ack = () => on.mock.calls.find(([event]) => event === "trip.subscribed")?.[1]({
      type: "trip.subscribed", trip_id: "one",
    });

    await vi.advanceTimersByTimeAsync(0);
    ack();
    expect(joined).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(send).toHaveBeenCalledTimes(2);
    ack();
    expect(refresh).not.toHaveBeenCalled();

    // A renewal answered on a new socket is a real rejoin and must reconcile.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    status.mock.calls[0][0]("reconnecting");
    status.mock.calls[0][0]("connected");
    ack();
    expect(refresh.mock.calls).toEqual([["all"]]);

    // A renewal that cannot be sent still reconciles.
    send.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(refresh.mock.calls).toEqual([["all"], ["all"]]);
    stop();
  });

  it("preserves first-load errors during the handshake and keeps forms active on the initial check", async () => {
    const first = Promise.withResolvers<string>();
    const fetch = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue("new");
    const read = new TripTabRead<string>(fetch, () => "retry");
    const viewer = subscriber();
    const leave = read.subscribe(viewer);
    read.joined();
    first.reject(new Error("offline"));
    await vi.advanceTimersByTimeAsync(0);
    expect(viewer.failed).toHaveBeenCalledWith("retry");
    expect(fetch).toHaveBeenCalledOnce();
    await read.reload(viewer.result);
    viewer.refreshing.mockClear();
    read.joined();
    expect(viewer.refreshing).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(viewer.result).toHaveBeenCalledTimes(2);
    leave();
    read.clear();
  });

  it("rereads an open tab when the first join comes after its preview expired", async () => {
    const fetch = vi.fn().mockResolvedValueOnce("old").mockResolvedValue("new");
    const read = new TripTabRead<string>(fetch, () => "retry");
    const viewer = subscriber();
    const leave = read.subscribe(viewer);
    await vi.advanceTimersByTimeAsync(61_000);
    read.joined();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(viewer.result).toHaveBeenLastCalledWith(expect.objectContaining({ data: "new" }));
    leave();
    read.joined();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not let a late first join cut a Retry-After wait short", async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error("429")).mockResolvedValue("new");
    const read = new TripTabRead<string>(fetch, () => ({ message: "wait", retryAt: Date.now() + 90_000 }));
    const leave = read.subscribe(subscriber());
    await vi.advanceTimersByTimeAsync(61_000);
    read.joined();
    await vi.advanceTimersByTimeAsync(28_000);
    expect(fetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    leave();
    read.clear();
  });

  it("keeps a waiting hint when a local reload does not follow a write", async () => {
    const read = new TripTabRead(async () => "data", () => "failed");
    const tab = subscriber();
    read.subscribe(tab);
    await vi.advanceTimersByTimeAsync(0);
    await read.reload(tab.result, true);
    expect(tab.refreshing).toHaveBeenLastCalledWith(false);
    read.invalidate();
    await read.reload(tab.result, true);
    expect(tab.refreshing).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(tab.result).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["the silent read after the first join", (read: TripTabRead<string>) => read.joined()],
    ["a refresh that still owes that read", (read: TripTabRead<string>) => { void read.reload(); read.joined(); }],
  ])("still checks the data beside the tab when a local reload replaces %s", async (_, start) => {
    const read = new TripTabRead(
      (signal) => new Promise<string>((resolve) => setTimeout(() => resolve(signal.aborted ? "old" : "data"), 50)),
      () => "failed",
    );
    const tab = subscriber();
    read.subscribe(tab);
    await vi.advanceTimersByTimeAsync(50);
    start(read);
    await vi.advanceTimersByTimeAsync(10);
    tab.refreshing.mockClear();
    void read.reload(tab.result);
    expect(tab.refreshing.mock.calls).toEqual([[false]]);
    await vi.advanceTimersByTimeAsync(50);
    expect(tab.refreshing.mock.calls).toEqual([[false], [true]]);
    void read.reload(tab.result);
    await vi.advanceTimersByTimeAsync(50);
    expect(tab.refreshing.mock.calls).toEqual([[false], [true], [false]]);
  });

  it("shares a single foreground read with Today without rejoining the socket", async () => {
    const send = vi.spyOn(wsManager, "send").mockReturnValue(true);
    const fetch = vi.fn().mockResolvedValue("itinerary");
    const read = new TripTabRead<string>(fetch, () => "failed");
    const today = subscriber();
    const leave = read.subscribe(today);
    await vi.advanceTimersByTimeAsync(0);
    const foreground = () => void read.reload(today.result);
    document.addEventListener("visibilitychange", foreground);
    const stop = subscribeTripTabs("one", (tab) => {
      if (tab === "timeline" || tab === "all") read.invalidate();
    }, vi.fn(), vi.fn());
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(500);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledOnce();
    document.removeEventListener("visibilitychange", foreground);
    stop();
    leave();
    read.clear();
  });

  it("coalesces bursts for shared consumers and never accepts a superseded result", async () => {
    const old = Promise.withResolvers<string>();
    const fetch = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue("new");
    const read = new TripTabRead<string>(fetch, () => "failed");
    const overview = subscriber();
    const timeline = subscriber();
    const remove = read.subscribe(overview);
    const leave = read.subscribe(timeline);
    for (let i = 0; i < 40; i++) read.invalidate();
    expect(fetch.mock.calls[0][0].aborted).toBe(true);
    old.resolve("old");
    await vi.advanceTimersByTimeAsync(250);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const listener of [overview, timeline]) {
      expect(listener.result).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: "new" }));
    }
    remove();
    read.invalidate();
    await read.reload(timeline.result);
    await vi.advanceTimersByTimeAsync(300);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(overview.result).toHaveBeenCalledOnce();
    expect(timeline.refreshing).toHaveBeenLastCalledWith(false);
    leave();
    expect(read.initial().preview).toBe(true);
    read.invalidate();
    expect(read.initial().data).toBeNull();
    await vi.advanceTimersByTimeAsync(300);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
