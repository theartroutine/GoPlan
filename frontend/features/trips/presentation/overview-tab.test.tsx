import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TripRole, TripStatus } from "@/features/trips/domain/types";

const tripContextValue = {
  tripId: "trip-1",
  data: {
    trip: {
      id: "trip-1",
      name: "Trip",
      destination: "Da Lat",
      cover_image_url: null as string | null,
      status: "PLANNING" as TripStatus,
      timezone: "Asia/Tokyo",
      start_date: "2026-05-30",
      end_date: "2026-06-02",
      budget_estimate: null as string | null,
      currency_code: "VND",
      description: "" as string,
    },
    members: [
      {
        membership_id: "m-1",
        role: "CAPTAIN" as const,
        joined_at: "2026-05-01T00:00:00Z",
        user: {
          id: "u-1",
          display_name: "Alice",
          identify_tag: "alice",
          avatar_url: null,
        },
      },
    ],
    my_membership: { role: "CAPTAIN" as TripRole, status: "ACTIVE", joined_at: "" },
  },
  loading: false,
  error: null,
  notFound: false,
  refresh: vi.fn(),
  syncBudget: vi.fn(),
};

vi.mock("@/features/trips/presentation/trip-context", () => ({
  useTripContext: () => tripContextValue,
}));

vi.mock("./trip-tab-data", () => ({
  useTimelineData: () => ({ data: null, loading: true }),
  useExpensesData: () => ({
    data: {
      ...tripContextValue.data.trip,
      expenses: [],
      summary: { total_amount: "0" },
      permissions: { can_manage_expenses: true },
    },
    loading: false, preview: false, error: null,
  }),
}));

import { OverviewTab } from "./overview-tab";

describe("OverviewTab", () => {
  afterEach(() => {
    vi.useRealTimers();
    tripContextValue.data.my_membership.role = "CAPTAIN";
    tripContextValue.data.trip.status = "PLANNING";
  });

  it("uses midnight in the trip timezone even while the overview stays open", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-29T14:59:30Z"));
    render(<OverviewTab />);
    expect(screen.getByText("Scheduled start in 1 day")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText("Still planning")).toBeInTheDocument();
  });

  it.each([
    ["MEMBER", "PLANNING"],
    ["MEMBER", "ONGOING"],
    ["CAPTAIN", "COMPLETED"],
    ["CAPTAIN", "CANCELLED"],
  ] as const)("hides edit and invite links for %s on %s trips", (role, status) => {
    const { trip, my_membership } = tripContextValue.data;
    trip.status = status;
    trip.description = "";
    trip.budget_estimate = null;
    my_membership.role = role;
    render(<OverviewTab />);
    expect(screen.queryByRole("link", { name: /Set a budget|Set a description|Invite/i })).toBeNull();
  });

  it("renders Dates + Members + Budget and About empty states when optional fields are absent", () => {
    tripContextValue.data.trip.budget_estimate = null;
    tripContextValue.data.trip.description = "";
    render(<OverviewTab />);
    expect(screen.getByText(/May 30/)).toBeInTheDocument();
    expect(screen.getByText(/1 member/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Not set yet/i)).toHaveLength(2);
    expect(screen.getByText(/^About$/)).toBeInTheDocument();
    expect(screen.queryByText(/Set a description/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Add a description" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Trip polls" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Documents/ })).toBeNull();
  });

  it("renders Budget total and Description when present", () => {
    tripContextValue.data.trip.budget_estimate = "4000000.00";
    tripContextValue.data.trip.description = "We will fly out together.";
    render(<OverviewTab />);
    expect(screen.getByText(/per person/i)).toBeInTheDocument();
    expect(screen.getByText(/^About$/)).toBeInTheDocument();
    expect(screen.getByText("We will fly out together.")).toBeInTheDocument();
  });
});
