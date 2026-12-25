import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TripDetailResponse } from "@/features/trips/domain/types";

const tripsApiMock = vi.hoisted(() => ({
  bffCancelInvitation: vi.fn(),
  bffGetInvitations: vi.fn(),
  bffGetInvitableFriends: vi.fn(),
  bffSendInvitations: vi.fn(),
  bffLeaveTrip: vi.fn(),
  push: vi.fn(),
  transfer: vi.fn(),
  bffRemoveMember: vi.fn(),
}));

const tripContextMock = vi.hoisted(() => ({
  useTripContext: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: tripsApiMock.push }) }));
vi.mock("@/features/trips/infrastructure/captaincy-api", () => ({ transferCaptaincy: tripsApiMock.transfer }));
vi.mock("@/features/trips/infrastructure/trips-api", () => tripsApiMock);
vi.mock("@/features/trips/presentation/trip-context", () => tripContextMock);

import { MembersTab } from "@/features/trips/presentation/members-tab";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";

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

  it("distinguishes a failed friend lookup from an empty list and retries in place", async () => {
    tripsApiMock.bffGetInvitations.mockResolvedValue({ invitations: [] });
    tripsApiMock.bffGetInvitableFriends.mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce({ users: [{ id: "friend", display_name: "Minh An", identify_tag: null }] });
    render(<MembersTab />);
    fireEvent.click(screen.getByRole("button", { name: "Invite" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to load friends");
    expect(screen.queryByText("No eligible friends to invite.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Minh An")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    tripsApiMock.bffSendInvitations.mockRejectedValueOnce(new Error());
    const friend = screen.getByRole("checkbox");
    fireEvent.click(friend);
    fireEvent.click(screen.getByRole("button", { name: "Invite (1)" }));
    expect(friend).toBeDisabled();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not confirm the invitations were sent");
    expect(friend).toBeEnabled();
    expect(friend).toBeChecked();
    // The outcome is unknown, so resending the same selection reuses the retry key.
    tripsApiMock.bffSendInvitations.mockResolvedValueOnce({ invitations: [] });
    fireEvent.click(screen.getByRole("button", { name: "Invite (1)" }));
    await waitFor(() => expect(tripsApiMock.bffSendInvitations).toHaveBeenCalledTimes(2));
    const [first, second] = tripsApiMock.bffSendInvitations.mock.calls;
    expect(first).toEqual(["trip-1", ["friend"], expect.any(String)]);
    expect(second).toEqual(first);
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

  it.each([
    ["loading", () => new Promise(() => {}), "Loading pending invitations..."],
    ["a list", async () => ({ invitations: [{ id: "1", invitee: { display_name: "New guest" } }] }), "New guest"],
    ["an error", async () => { throw new Error(); }, "Could not load pending invitations."],
  ])("keeps Transfer captaincy above invitations showing %s", async (_, read, text) => {
    const data = makeTripDetailResponse();
    data.members.push({
      membership_id: "member-2",
      can_receive_captaincy: true,
      role: "MEMBER",
      joined_at: "2026-05-01T00:00:00Z",
      user: { id: "user-2", display_name: "Casey", identify_tag: "casey#0001", avatar_url: null },
    });
    tripContextMock.useTripContext.mockReturnValue({ tripId: "trip-1", data, refresh: vi.fn() });
    tripsApiMock.bffGetInvitations.mockImplementationOnce(read);
    render(<MembersTab />);
    const invitations = await screen.findByText(text, { exact: false });
    expect(screen.getByRole("button", { name: "Transfer captaincy" }).compareDocumentPosition(invitations))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("keeps only the height of the error while it retries, not of the list", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(70);
    tripsApiMock.bffGetInvitations.mockRejectedValueOnce(new Error());
    render(<MembersTab />);
    tripsApiMock.bffGetInvitations.mockResolvedValueOnce({
      invitations: [{ id: "1", invitee: { display_name: "New guest" } }],
    });
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    const status = screen.getByText("Loading pending invitations...").parentElement;
    expect(status).toHaveStyle({ minHeight: "70px" });
    expect(status).not.toContainElement(await screen.findByText("New guest"));
    height.mockRestore();
  });
});

describe("Removing a member", () => {
  const refresh = vi.fn();

  function renderWithMember() {
    const data = makeTripDetailResponse();
    const user = { ...data.members[0].user, id: "user-2", display_name: "Sam", identify_tag: "sam#1234" };
    data.members.push({ ...data.members[0], membership_id: "member-2", user, role: "MEMBER", can_receive_captaincy: true });
    tripContextMock.useTripContext.mockReturnValue({ tripId: data.trip.id, data, refresh });
    render(<TripPreviewProvider><MembersTab /></TripPreviewProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Remove Sam" }));
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "Remove Sam?" })).getByRole("button", { name: "Remove" }));
  }

  const apiError = (status: number, code: string) =>
    Object.assign(new Error(code), { isAxiosError: true, response: { status, data: { error_code: code } } });

  beforeEach(() => {
    vi.resetAllMocks();
    tripsApiMock.bffGetInvitations.mockResolvedValue({ invitations: [] });
  });

  it("refreshes the roster and explains when the member already left", async () => {
    tripsApiMock.bffRemoveMember.mockRejectedValueOnce(apiError(404, "MEMBER_NOT_FOUND"));
    renderWithMember();
    expect(await screen.findByRole("alert")).toHaveTextContent("Sam is no longer a member of this trip.");
    expect(tripsApiMock.bffRemoveMember).toHaveBeenCalledExactlyOnceWith("trip-1", "user-2");
    expect(refresh).toHaveBeenCalledExactlyOnceWith({ background: true });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByText("Trip access lost. Reload to try again.")).toBeNull();
  });

  it("reports lost trip access instead of offering a retry", async () => {
    tripsApiMock.bffRemoveMember.mockRejectedValueOnce(apiError(404, "TRIP_NOT_FOUND"));
    renderWithMember();
    expect(await screen.findByRole("alert")).toHaveTextContent("Trip access lost. Reload to try again.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByText(/Please try again/)).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("Cancelling a pending invitation", () => {
  const refresh = vi.fn();
  const invitation = {
    id: "inv-1",
    invitee: { id: "guest", display_name: "Sam", identify_tag: "sam#1234" },
    status: "PENDING",
    created_at: "2026-05-02T00:00:00Z",
  };

  beforeEach(() => {
    vi.resetAllMocks();
    tripContextMock.useTripContext.mockReturnValue({
      tripId: "trip-1", data: makeTripDetailResponse(), refresh,
    });
    tripsApiMock.bffGetInvitations.mockResolvedValue({ invitations: [invitation] });
  });

  async function openConfirmation() {
    render(<MembersTab />);
    const trigger = await screen.findByRole("button", { name: "Cancel invite for Sam" });
    trigger.focus();
    fireEvent.click(trigger);
    return { trigger, dialog: screen.getByRole("alertdialog", { name: "Cancel invitation for Sam?" }) };
  }

  it("confirms before cancelling and keeps the invitation on Escape", async () => {
    const { trigger, dialog } = await openConfirmation();
    expect(screen.getByRole("button", { name: "Keep invitation" })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.getByText("Sam")).toBeVisible();
    expect(tripsApiMock.bffCancelInvitation).not.toHaveBeenCalled();
  });

  it("removes the cancelled invitation and returns focus to Invite", async () => {
    tripsApiMock.bffCancelInvitation.mockResolvedValueOnce({ ...invitation, status: "CANCELLED" });
    await openConfirmation();
    tripsApiMock.bffGetInvitations.mockResolvedValue({ invitations: [] });
    fireEvent.click(screen.getByRole("button", { name: "Cancel invitation" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(tripsApiMock.bffCancelInvitation).toHaveBeenCalledExactlyOnceWith("trip-1", "inv-1");
    expect(screen.queryByText("Sam")).toBeNull();
    expect(screen.queryByText(/Pending invitations/)).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Invite" })).toHaveFocus());
  });

  it("keeps the confirmation open after a failure and allows a retry", async () => {
    tripsApiMock.bffCancelInvitation.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(invitation);
    await openConfirmation();
    const confirm = screen.getByRole("button", { name: "Cancel invitation" });
    fireEvent.click(confirm);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not cancel the invitation for Sam.");
    expect(screen.getByText("Sam")).toBeInTheDocument();
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(tripsApiMock.bffCancelInvitation).toHaveBeenCalledTimes(2);
  });

  it("reloads in the background when the invitee answered first", async () => {
    tripsApiMock.bffCancelInvitation.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 409, data: { error_code: "INVITATION_ERROR" } },
    });
    await openConfirmation();
    tripsApiMock.bffGetInvitations.mockResolvedValue({ invitations: [] });
    fireEvent.click(screen.getByRole("button", { name: "Cancel invitation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The invitation for Sam is no longer pending.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(refresh).toHaveBeenCalledExactlyOnceWith({ background: true });
    expect(screen.queryByText("Sam")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Invite" })).toHaveFocus());
    await waitFor(() => expect(tripsApiMock.bffGetInvitations).toHaveBeenCalledTimes(2));
  });

  it("does not let a list read that started earlier restore a cancelled invitation", async () => {
    let finishStaleRead: (value: { invitations: typeof invitation[] }) => void = () => {};
    tripsApiMock.bffCancelInvitation.mockResolvedValueOnce({ ...invitation, status: "CANCELLED" });
    const { trigger } = await openConfirmation();
    expect(trigger).toBeVisible();
    // A roster change starts another read while the confirmation is open.
    tripsApiMock.bffGetInvitations
      .mockReturnValueOnce(new Promise((resolve) => { finishStaleRead = resolve; }))
      .mockResolvedValue({ invitations: [] });
    const data = makeTripDetailResponse();
    data.members[0] = { ...data.members[0], membership_id: "member-1b" };
    tripContextMock.useTripContext.mockReturnValue({ tripId: "trip-1", data, refresh });
    fireEvent.click(screen.getByRole("button", { name: "Cancel invitation" }));
    await waitFor(() => expect(screen.queryByText("Sam")).toBeNull());
    await waitFor(() => expect(tripsApiMock.bffGetInvitations).toHaveBeenCalledTimes(3));
    await act(async () => finishStaleRead({ invitations: [invitation] }));
    expect(screen.queryByText("Sam")).toBeNull();
  });

  it("refreshes the trip when the viewer is no longer captain", async () => {
    tripsApiMock.bffCancelInvitation.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 403, data: { error_code: "NOT_CAPTAIN" } },
    });
    await openConfirmation();
    fireEvent.click(screen.getByRole("button", { name: "Cancel invitation" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledExactlyOnceWith({ background: true }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("hides the action from members", () => {
    const data = makeTripDetailResponse();
    data.my_membership.role = "MEMBER";
    tripContextMock.useTripContext.mockReturnValue({ tripId: "trip-1", data, refresh });
    render(<MembersTab />);
    expect(screen.queryByRole("button", { name: /Cancel invite/ })).toBeNull();
    expect(tripsApiMock.bffGetInvitations).not.toHaveBeenCalled();
  });
});

describe("Leaving from Members", () => {
  let data: TripDetailResponse;
  const refresh = vi.fn();
  beforeEach(() => {
    vi.resetAllMocks();
    data = makeTripDetailResponse();
    data.my_membership.role = "MEMBER";
    tripContextMock.useTripContext.mockReturnValue({ tripId: data.trip.id, data, refresh });
  });

  it("closes a stale confirmation when the viewer becomes captain", () => {
    const { rerender } = render(<MembersTab />);
    fireEvent.click(screen.getByRole("button", { name: "Leave Trip" }));
    tripsApiMock.bffGetInvitations.mockResolvedValue({ invitations: [] });
    data.my_membership.role = "CAPTAIN";
    rerender(<MembersTab />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Leave Trip" })).toBeNull();
    expect(tripsApiMock.bffLeaveTrip).not.toHaveBeenCalled();
  });

  it("hides Leave for inactive members", () => {
    data.my_membership.status = "LEFT";
    render(<MembersTab />);
    expect(screen.queryByRole("button", { name: "Leave Trip" })).toBeNull();
  });

  it("focuses Cancel and returns to Leave Trip without leaving on Escape", async () => {
    render(<MembersTab />);
    const trigger = screen.getByRole("button", { name: "Leave Trip" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("alertdialog", { name: "Leave this trip?" });
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(tripsApiMock.bffLeaveTrip).not.toHaveBeenCalled();
  });

  it("keeps the confirmation focused after a failed leave and allows a retry", async () => {
    tripsApiMock.bffLeaveTrip.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(undefined);
    render(<MembersTab />);
    fireEvent.click(screen.getByRole("button", { name: "Leave Trip" }));
    const confirm = screen.getByRole("button", { name: "Yes, leave" });
    confirm.focus();
    fireEvent.click(confirm);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not leave trip.");
    expect(confirm).toHaveFocus();
    expect(tripsApiMock.push).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(tripsApiMock.push).toHaveBeenCalledWith("/"));
  });

  it("refreshes Members in place if the viewer became captain", async () => {
    tripsApiMock.bffLeaveTrip.mockRejectedValueOnce({
      response: { status: 400, data: { error_code: "CAPTAIN_CANNOT_LEAVE" } },
    });
    render(<MembersTab />);
    fireEvent.click(screen.getByRole("button", { name: "Leave Trip" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, leave" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(tripsApiMock.push).not.toHaveBeenCalled();
  });

  it.each(["COMPLETED", "CANCELLED"] as const)("hides Leave for %s trips", (status) => {
    data.trip.status = status;
    render(<MembersTab />);
    expect(screen.queryByRole("button", { name: "Leave Trip" })).toBeNull();
  });
});
