import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { InvitableFriend } from "@/features/trips/domain/types";

const tripsApiMock = vi.hoisted(() => ({
  bffGetInvitableFriends: vi.fn(),
  bffSendInvitations: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/trips-api", () => tripsApiMock);

import { InviteMembersModal } from "@/features/trips/presentation/invite-members-modal";

function friend(n: number): InvitableFriend {
  return { id: `user-${n}`, display_name: `Friend ${n}`, identify_tag: `friend${n}#000${n % 10}` };
}

function friends(count: number): InvitableFriend[] {
  return Array.from({ length: count }, (_, i) => friend(i + 1));
}

const rejected = (errorCode: string) => ({
  isAxiosError: true,
  response: { status: 400, data: { detail: "Cannot invite this user.", error_code: errorCode } },
});

function renderModal() {
  const onClose = vi.fn();
  const onInvited = vi.fn();
  render(<InviteMembersModal tripId="trip-1" onClose={onClose} onInvited={onInvited} />);
  return { onClose, onInvited };
}

function checkbox(name: string) {
  return screen.getByRole("checkbox", { name: new RegExp(`^${name}\\b`) });
}

async function select(...names: string[]) {
  for (const name of names) fireEvent.click(await screen.findByRole("checkbox", { name: new RegExp(`^${name}\\b`) }));
}

function sentRequestIds() {
  return tripsApiMock.bffSendInvitations.mock.calls.map((call) => call[2]);
}

describe("InviteMembersModal", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("skips unchanged friends when toggling a selection below the limit", async () => {
    const readName = vi.fn(() => "Friend 2");
    const unchanged = { ...friend(2), get display_name() { return readName(); } };
    tripsApiMock.bffGetInvitableFriends.mockResolvedValue({ users: [friend(1), unchanged] });
    renderModal();

    const first = await screen.findByRole("checkbox", { name: /^Friend 1\b/ });
    expect(screen.getByText("Friend 2")).toBeInTheDocument();
    readName.mockClear();
    fireEvent.click(first);
    expect(first).toBeChecked();
    fireEvent.click(first);
    expect(first).not.toBeChecked();
    expect(readName).not.toHaveBeenCalled();
  });

  it("allows 20 friends per batch and blocks the 21st", async () => {
    tripsApiMock.bffGetInvitableFriends.mockResolvedValue({ users: friends(21) });
    tripsApiMock.bffSendInvitations.mockResolvedValue({ invitations: [] });
    renderModal();

    await select(...friends(20).map((f) => f.display_name));

    expect(screen.getByRole("button", { name: "Invite (20)" })).toBeEnabled();
    expect(screen.getByText(/up to 20 friends at a time/)).toBeInTheDocument();
    expect(checkbox("Friend 21")).toBeDisabled();
    fireEvent.click(checkbox("Friend 21"));
    expect(checkbox("Friend 21")).not.toBeChecked();

    fireEvent.click(checkbox("Friend 20"));
    expect(checkbox("Friend 21")).toBeEnabled();
    expect(screen.queryByText(/up to 20 friends at a time/)).not.toBeInTheDocument();
    fireEvent.click(checkbox("Friend 20"));

    fireEvent.click(screen.getByRole("button", { name: "Invite (20)" }));
    await waitFor(() => expect(tripsApiMock.bffSendInvitations).toHaveBeenCalledTimes(1));
    expect(tripsApiMock.bffSendInvitations.mock.calls[0][1]).toHaveLength(20);
  });

  it("drops recipients a stale list still offered and waits for the captain to review", async () => {
    tripsApiMock.bffGetInvitableFriends
      .mockResolvedValueOnce({ users: friends(3) })
      .mockResolvedValueOnce({ users: [friend(1), { ...friend(3), display_name: "Renamed" }] });
    tripsApiMock.bffSendInvitations
      .mockRejectedValueOnce(rejected("ALREADY_MEMBER"))
      .mockResolvedValueOnce({ invitations: [] });
    const { onClose, onInvited } = renderModal();

    await select("Friend 1", "Friend 2", "Friend 3");
    fireEvent.click(screen.getByRole("button", { name: "Invite (3)" }));

    const notice = await screen.findByText(/1 selected friend can no longer be invited and was removed/);
    expect(notice).toHaveAttribute("role", "alert");
    expect(notice.textContent).not.toMatch(/Friend 2|deactivat|disabled/i);
    expect(screen.queryByRole("checkbox", { name: /^Friend 2\b/ })).not.toBeInTheDocument();
    expect(checkbox("Friend 1")).toBeChecked();
    expect(checkbox("Renamed")).toBeChecked();
    expect(checkbox("Renamed")).toBeEnabled();
    // Nothing is resent until the captain confirms the reviewed selection.
    expect(tripsApiMock.bffSendInvitations).toHaveBeenCalledTimes(1);
    expect(onInvited).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Invite (2)" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(tripsApiMock.bffSendInvitations.mock.calls[1][1]).toEqual(["user-1", "user-3"]);
    expect(sentRequestIds()[1]).not.toBe(sentRequestIds()[0]);
    expect(onInvited).toHaveBeenCalledTimes(1);
  });

  it("treats an unknown or unavailable recipient like any other rejection", async () => {
    tripsApiMock.bffGetInvitableFriends
      .mockResolvedValueOnce({ users: friends(2) })
      .mockResolvedValueOnce({ users: [friend(1)] });
    tripsApiMock.bffSendInvitations.mockRejectedValueOnce(rejected("INVITE_ERROR"));
    renderModal();

    await select("Friend 1", "Friend 2");
    fireEvent.click(screen.getByRole("button", { name: "Invite (2)" }));

    expect(await screen.findByText(/1 selected friend can no longer be invited/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invite (1)" })).toBeEnabled();
  });

  it("keeps sending disabled until a failed refresh succeeds", async () => {
    tripsApiMock.bffGetInvitableFriends
      .mockResolvedValueOnce({ users: friends(2) })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ users: [friend(2)] });
    tripsApiMock.bffSendInvitations.mockRejectedValueOnce(rejected("NOT_FRIEND"));
    renderModal();

    await select("Friend 1", "Friend 2");
    fireEvent.click(screen.getByRole("button", { name: "Invite (2)" }));

    expect(await screen.findByText(/Could not check who can still be invited/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invite (2)" })).toBeDisabled();
    expect(checkbox("Friend 1")).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Reload list" }));

    expect(await screen.findByText(/1 selected friend can no longer be invited/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invite (1)" })).toBeEnabled();
    expect(checkbox("Friend 2")).toBeChecked();
    expect(tripsApiMock.bffSendInvitations).toHaveBeenCalledTimes(1);
  });

  it("reports a rejection with nothing to remove without resending", async () => {
    tripsApiMock.bffGetInvitableFriends.mockResolvedValue({ users: friends(2) });
    tripsApiMock.bffSendInvitations.mockRejectedValueOnce(rejected("INVITE_ERROR"));
    renderModal();

    await select("Friend 1");
    fireEvent.click(screen.getByRole("button", { name: "Invite (1)" }));

    expect(await screen.findByText(/Review your selection and try again/)).toBeInTheDocument();
    expect(checkbox("Friend 1")).toBeChecked();
    expect(tripsApiMock.bffSendInvitations).toHaveBeenCalledTimes(1);
  });

  it("retries a lost response with the same request ID and keeps the selection", async () => {
    tripsApiMock.bffGetInvitableFriends.mockResolvedValue({ users: friends(2) });
    tripsApiMock.bffSendInvitations
      .mockRejectedValueOnce({ isAxiosError: true, code: "ECONNABORTED" })
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 504, data: {} } })
      .mockResolvedValueOnce({ invitations: [] });
    const { onClose } = renderModal();

    await select("Friend 2", "Friend 1");
    fireEvent.click(screen.getByRole("button", { name: "Invite (2)" }));
    expect(await screen.findByText(/It will not send them twice/)).toBeInTheDocument();
    expect(checkbox("Friend 1")).toBeChecked();
    expect(checkbox("Friend 2")).toBeChecked();
    // A lost response does not reload the list or drop anyone.
    expect(tripsApiMock.bffGetInvitableFriends).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Invite (2)" }));
    await waitFor(() => expect(tripsApiMock.bffSendInvitations).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByRole("button", { name: "Invite (2)" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [first, second, third] = sentRequestIds();
    expect(first).toEqual(expect.any(String));
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it("sends one request when Invite is clicked twice", async () => {
    tripsApiMock.bffGetInvitableFriends.mockResolvedValue({ users: friends(2) });
    let resolveSend: (value: { invitations: [] }) => void = () => {};
    tripsApiMock.bffSendInvitations.mockReturnValue(new Promise((resolve) => { resolveSend = resolve; }));
    const { onClose } = renderModal();

    await select("Friend 1");
    const invite = screen.getByRole("button", { name: "Invite (1)" });
    fireEvent.click(invite);
    fireEvent.click(invite);
    expect(await screen.findByRole("button", { name: "Sending..." })).toBeDisabled();
    expect(checkbox("Friend 1")).toBeChecked();
    expect(checkbox("Friend 1")).toBeDisabled();
    expect(checkbox("Friend 2")).toBeDisabled();

    resolveSend({ invitations: [] });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(tripsApiMock.bffSendInvitations).toHaveBeenCalledTimes(1);
  });
});
