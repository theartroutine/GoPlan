import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { lifetime, onOfflineChange, readOffline } from "@/public/offline-store.js";
import { OfflineItinerary } from "./offline-itinerary";

vi.mock("@/features/auth/application/auth-context", () => {
  const user = { id: "viewer" };
  return { useAuth: () => ({ user }) };
});
vi.mock("@/features/trips/application/offline-itinerary", () => ({ saveItinerary: vi.fn() }));
vi.mock("@/shared/offline/session", () => ({ offlineAvailable: () => true }));
vi.mock("@/public/offline-store.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/public/offline-store.js")>(),
  accountId: async (id: string) => id,
  onOfflineChange: vi.fn(() => () => {}),
  readOffline: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

async function mount() {
  vi.mocked(readOffline).mockResolvedValue({ revision: "empty", records: [] });
  render(<OfflineItinerary tripId="trip" blocked={false} />);
  await act(async () => {});
  expect(readOffline).toHaveBeenCalledOnce();
  return vi.mocked(onOfflineChange).mock.calls[0][0];
}

it("skips only document broadcasts and still reads on general, legacy, unknown and focus events", async () => {
  const notify = await mount();
  await act(async () => { notify(new MessageEvent("message", { data: "documents-only" })); });
  expect(readOffline).toHaveBeenCalledOnce();

  for (const data of ["changed", "future", null, { kind: "documents-only" }]) {
    await act(async () => { notify(new MessageEvent("message", { data })); });
  }
  await act(async () => { notify(); });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(readOffline).toHaveBeenCalledTimes(7);
});

it("keeps the expiry timer active through document changes", async () => {
  vi.useFakeTimers();
  vi.mocked(readOffline).mockResolvedValueOnce({
    owner: "viewer", revision: "saved", records: [{
      tripId: "trip", membership: "member", savedAt: Date.now() - lifetime + 1000,
      iv: new Uint8Array(), data: new ArrayBuffer(0),
    }],
  });
  const notify = await mount();
  expect(screen.getByRole("button", { name: "Saved offline itinerary" })).toBeVisible();
  await act(async () => {
    vi.advanceTimersByTime(500);
    notify(new MessageEvent("message", { data: "documents-only" }));
  });
  expect(readOffline).toHaveBeenCalledOnce();
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(readOffline).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Save offline itinerary" })).toBeVisible();
});
