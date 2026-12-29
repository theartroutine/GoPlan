import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { documentIndex } from "@/public/offline-document-store";
import { onOfflineChange } from "@/public/offline-store";
import { useOfflineCopies } from "./offline-controls";

vi.mock("@/public/offline-store", () => ({
  accountId: async (id: string) => id,
  onOfflineChange: vi.fn(() => () => {}),
}));
vi.mock("@/public/offline-document-store", () => ({
  documentIndex: vi.fn(),
  expires: (copy: { saved: number }) => copy.saved + 1000,
}));

const vault = { viewer_id: "viewer", membership_id: "active", documents: [], activities: [], terminal: false };
const copy = {
  trip: "trip", membership: "active", id: "ticket", version: 1, saved: 1000,
  revision: "one", locked: false, verified: 1, barrier: 0,
};
const index = { account: "viewer", generation: "one", sequence: 1, copies: [copy], pending: [] };

async function mountCopies() {
  vi.useFakeTimers({ now: 1000 });
  vi.stubGlobal("BroadcastChannel", class {});
  vi.mocked(documentIndex).mockResolvedValue(index);
  const { result } = renderHook(() => useOfflineCopies("trip", vault));
  await act(async () => {});
  expect(result.current).toEqual([copy]);
  const [notify] = vi.mocked(onOfflineChange).mock.calls[0];
  return { result, refresh: () => act(async () => { notify(); }) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("keeps the same list after an unrelated broadcast and still refreshes at expiry", async () => {
  const { result, refresh } = await mountCopies();
  const original = result.current;
  vi.advanceTimersByTime(600);
  vi.mocked(documentIndex).mockResolvedValueOnce({
    ...index, sequence: 2, copies: [{ ...copy }, { ...copy, trip: "other", locked: true }],
  });
  await refresh();
  expect(documentIndex).toHaveBeenCalledTimes(2);
  expect(result.current).toBe(original);

  vi.mocked(documentIndex).mockResolvedValueOnce({ ...index, copies: [] });
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(result.current).toEqual([]);
});

it.each([
  { locked: true }, { saved: 999 }, { revision: "two" }, { version: 2 },
  { verified: 2 }, { barrier: 2 }, { id: "another" },
])("publishes changed metadata even with the same copy count: %o", async (change) => {
  const { result, refresh } = await mountCopies();
  const updated = { ...copy, ...change };
  vi.mocked(documentIndex).mockResolvedValueOnce({ ...index, copies: [updated] });
  await refresh();
  expect(result.current).toEqual([updated]);
});

it("publishes additions and changes in copy order", async () => {
  const { result, refresh } = await mountCopies();
  const second = { ...copy, id: "pass" };
  vi.mocked(documentIndex).mockResolvedValueOnce({ ...index, copies: [copy, second] });
  await refresh();
  expect(result.current).toEqual([copy, second]);
  vi.mocked(documentIndex).mockResolvedValueOnce({ ...index, copies: [second, copy] });
  await refresh();
  expect(result.current).toEqual([second, copy]);
});

it.each([
  { ...index, account: "other" },
  { ...index, copies: [{ ...copy, membership: "old" }] },
])("clears copies outside the current account or membership", async (snapshot) => {
  const { result, refresh } = await mountCopies();
  vi.mocked(documentIndex).mockResolvedValueOnce(snapshot);
  await refresh();
  expect(result.current).toEqual([]);
});

it("clears copies on a failed storage read", async () => {
  const { result, refresh } = await mountCopies();
  vi.mocked(documentIndex).mockRejectedValueOnce(new Error("Storage unavailable"));
  await refresh();
  expect(result.current).toEqual([]);
});
