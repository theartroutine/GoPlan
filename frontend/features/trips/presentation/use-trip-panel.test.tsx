import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { useTripAttention } from "./trip-attention";
import { TripInvalidations, type TripListener } from "./trip-invalidation";
import { useTripPanel } from "./use-trip-panel";

vi.mock("./trip-attention", () => ({ useTripAttention: vi.fn() }));

it("retires stale reads, coalesces hints around a write and detaches on collapse", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(useTripAttention).mockReturnValue({ counts: null, failed: false, invalidate: vi.fn() });
    const listeners = new Set<TripListener>();
    const emit: TripListener = (domain) => listeners.forEach((listener) => listener(domain));
    const old = { can_manage: true, version: 1 };
    const current = { can_manage: false, version: 3 };
    const first = Promise.withResolvers<typeof old>();
    const read = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(old).mockResolvedValue(current);
    const discard = vi.fn();
    const view = renderHook(() => useTripPanel("one", "polls", read, discard), {
      wrapper: ({ children }) => <TripInvalidations.Provider value={listeners}>{children}</TripInvalidations.Provider>,
    });
    await act(async () => {});
    expect(read).toHaveBeenCalledOnce();
    emit("checklist");
    expect(read.mock.calls[0][1].aborted).toBe(false);
    emit("polls");
    expect(read.mock.calls[0][1].aborted).toBe(true);
    await act(async () => first.resolve(current));
    expect(view.result.current.data).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(view.result.current.data).toBe(old);

    const save = Promise.withResolvers<typeof old>();
    const action = vi.fn(() => save.promise);
    const failed = vi.fn();
    act(() => {
      void view.result.current.write(action, failed);
      void view.result.current.write(action, failed);
      for (let i = 0; i < 30; i++) emit("polls");
      emit("trip");
    });
    await act(async () => vi.advanceTimersByTimeAsync(250));
    // A terminal detail can hide the attention shortcuts before the write returns.
    vi.mocked(useTripAttention).mockReturnValue(null);
    view.rerender();
    expect(action).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => save.resolve({ ...old, version: 2 }));
    expect(view.result.current.data).toHaveProperty("version", 2);
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(read).toHaveBeenCalledTimes(3);
    expect(view.result.current.data).toEqual(current);
    expect(view.result.current.busy).toBeNull();
    expect(discard).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();

    emit("all");
    view.unmount();
    expect(listeners.size).toBe(0);
    await vi.advanceTimersByTimeAsync(250);
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
