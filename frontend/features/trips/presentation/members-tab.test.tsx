import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TripDetailResponse } from "@/features/trips/domain/types";

const tripsApiMock = vi.hoisted(() => ({
  bffGetInvitations: vi.fn(),
  transfer: vi.fn(),
  bffRemoveMember: vi.fn(),
}));

const tripContextMock = vi.hoisted(() => ({
  useTripContext: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/captaincy-api", () => ({ transferCaptaincy: tripsApiMock.transfer }));
vi.mock("@/features/trips/infrastructure/trips-api", () => tripsApiMock);
vi.mock("@/features/trips/presentation/trip-context", () => tripContextMock);

import { MembersTab } from "@/features/trips/presentation/members-tab";

function makeTripDetailResponse(): TripDetailResponse {
  return {
    trip: {
      id: "trip-1",
      name: "Da Nang",
      destination: "Da Nang",
      destination_provider: "",
      destination_provider_id: "",
      destination_lat: null,
      destination_lng: null,
      destination_country_code: "",
      cover_image_url: "",
      start_date: "2026-06-01",
      end_date: "2026-06-05",
      description: "",
      status: "PLANNING",
      currency_code: "VND",
      timezone: "Asia/Ho_Chi_Minh",
      budget_estimate: null,
      cancelled_at: null,
      updated_at: "2026-05-01T00:00:00Z",
      created_at: "2026-05-01T00:00:00Z",
    },
    my_membership: {
      role: "CAPTAIN",
      status: "ACTIVE",
      joined_at: "2026-05-01T00:00:00Z",
    },
    members: [
      {
        membership_id: "member-1",
        can_receive_captaincy: false,
        role: "CAPTAIN",
        joined_at: "2026-05-01T00:00:00Z",
        user: {
          id: "user-1",
          display_name: "Captain User",
          identify_tag: "captain#0001",
          avatar_url: null,
        },
      },
    ],
  };
}

describe("MembersTab", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    tripContextMock.useTripContext.mockReturnValue({
      tripId: "trip-1",
      data: makeTripDetailResponse(),
      loading: false,
      error: null,
      notFound: false,
      refresh: vi.fn(),
    });
  });

  it("invalidates a selection when the member rejoins and closes on loss of authority", async () => {
    const data = makeTripDetailResponse();
    const user = { ...data.members[0].user, id: "other", display_name: "Sam", identify_tag: "sam#1234" };
    data.members.push({ ...data.members[0], membership_id: "first", user, role: "MEMBER", can_receive_captaincy: true });
    const refresh = vi.fn();
    tripContextMock.useTripContext.mockReturnValue({ tripId: data.trip.id, data, refresh });
    tripsApiMock.bffGetInvitations.mockResolvedValue({ invitations: [] });
    const { rerender } = render(<MembersTab />);
    fireEvent.click(screen.getByRole("button", { name: "Transfer captaincy" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "first" } });
    const confirm = screen.getByRole("button", { name: "Confirm transfer" });
    expect(confirm).toBeEnabled();
    data.members[1].membership_id = "rejoined";
    rerender(<MembersTab />);
    expect(confirm).toBeDisabled();
    data.my_membership.role = "MEMBER";
    rerender(<MembersTab />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByText("Invite by link")).toBeNull();
    expect(tripsApiMock.transfer).not.toHaveBeenCalled();
  });

  it("does not request pending invitations after completion cancels them", () => {
    const data = makeTripDetailResponse();
    data.trip.status = "COMPLETED";
    tripContextMock.useTripContext.mockReturnValue({ tripId: data.trip.id, data, refresh: vi.fn() });
    tripsApiMock.bffGetInvitations.mockResolvedValue({ invitations: [] });
    render(<MembersTab />);
    expect(tripsApiMock.bffGetInvitations).not.toHaveBeenCalled();
    expect(screen.queryByText("Loading pending invitations...")).toBeNull();
  });

  it("shows a scoped error when pending invitation loading is throttled", async () => {
    tripsApiMock.bffGetInvitations.mockRejectedValueOnce(
      Object.assign(new Error("Request failed with status 429"), {
        isAxiosError: true,
        response: { status: 429 },
      }),
    );

    render(<MembersTab />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load pending invitations. Please wait before retrying.",
    );
    expect(screen.getByText("Captain User")).toBeInTheDocument();
    expect(tripsApiMock.bffGetInvitations).toHaveBeenCalledOnce();
    tripsApiMock.bffGetInvitations.mockResolvedValueOnce({
      invitations: [{ id: "1", invitee: { display_name: "New guest" } }],
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("New guest")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(tripsApiMock.bffRemoveMember).not.toHaveBeenCalled();
  });
});
