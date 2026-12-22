import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { wsManager } from "@/features/realtime/infrastructure/ws-manager";
import { getTripAttention } from "@/features/trips/infrastructure/trip-attention-api";
import { TripProvider } from "./trip-context";
import { TripTabDataProvider } from "./trip-tab-data";
import { TripPreviewProvider } from "./trip-previews";
import { TripTabBar } from "./trip-tab-bar";
import { TripAttentionProvider } from "./trip-attention";

vi.mock("@/features/trips/infrastructure/trip-attention-api", () => ({ getTripAttention: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/trips/t/overview", useSearchParams: () => null }));
vi.mock("@/features/trips/infrastructure/trips-api", () => ({
  bffGetTrip: async () => ({ trip: { id: "t", status: "PLANNING" }, my_membership: { status: "ACTIVE", role: "MEMBER" } }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("recovers missed assignments when the socket rejoins after the preview expires", async () => {
  vi.useFakeTimers();
  const on = vi.spyOn(wsManager, "on");
  const counts = { status: "PLANNING", role: "MEMBER", unvoted_polls: 0, assigned_tasks: 2, review_proposals: null } as const;
  vi.mocked(getTripAttention).mockResolvedValue(counts);
  render(
    <TripProvider tripId="t">
      <TripPreviewProvider>
        <TripTabDataProvider>
          <TripAttentionProvider><TripTabBar /></TripAttentionProvider>
        </TripTabDataProvider>
      </TripPreviewProvider>
    </TripProvider>,
  );
  const join = on.mock.calls.find(([event]) => event === "trip.subscribed")?.[1];
  if (!join) throw Error("Missing subscription listener");
  const event = { type: "trip.subscribed", trip_id: "t" };
  act(() => join(event));
  await act(() => vi.advanceTimersByTimeAsync(61_000));
  expect(screen.getByRole("link", { name: "Checklist" })).toHaveAccessibleDescription("Incomplete tasks assigned to you: 2");
  vi.mocked(getTripAttention).mockResolvedValue({ ...counts, assigned_tasks: 3 });
  act(() => join(event));
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(screen.getByRole("link", { name: "Checklist" })).toHaveAccessibleDescription("Incomplete tasks assigned to you: 3");
});
