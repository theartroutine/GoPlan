import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExpenseProposal } from "@/features/trips/domain/expense-proposals";
import type { TripMemberItem } from "@/features/trips/domain/types";
import { decideProposal, listProposals, submitProposal } from "@/features/trips/infrastructure/expense-proposals-api";
import { ExpenseProposals } from "@/features/trips/presentation/expense-proposals";
import { TripDraftsProvider } from "@/features/trips/presentation/trip-drafts";
import { TripInvalidations, type TripListener } from "@/features/trips/presentation/trip-invalidation";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";

vi.mock("@/features/trips/infrastructure/expense-proposals-api", () => ({
  listProposals: vi.fn(), submitProposal: vi.fn(), decideProposal: vi.fn(),
}));

const members: TripMemberItem[] = ["Jo", "Ari", "Dana"].map((name, index) => ({
  membership_id: `membership-${index}`,
  user: { id: `user-${index}`, display_name: name, identify_tag: null, avatar_url: null },
  role: index === 0 ? "CAPTAIN" : "MEMBER",
  joined_at: "2026-01-01",
}));
const props = {
  tripId: "trip", userId: "user-1", members, currencyCode: "USD", captain: false,
  locked: false, reloadDashboard: vi.fn().mockResolvedValue(undefined),
};
const pending: ExpenseProposal = {
  id: "proposal", split_mode: "EQUAL", status: "PENDING", total_amount: "9.99", currency_code: "USD",
  title: "Taxi", description: "Arrival", proposer: members[1].user,
  participants: members.slice(0, 2).map(({ user }, index) => ({ ...user, share_amount: index ? "4.99" : "5.00" })),
  created_at: "2026-10-01", decided_by: null, decided_at: null, expense_id: null,
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });

describe("Expense proposals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listProposals).mockResolvedValue([pending]);
  });

  it("gates submission on a successful read, then retries the same draft with user IDs", async () => {
    vi.mocked(listProposals).mockRejectedValueOnce(new Error()).mockResolvedValueOnce([]);
    vi.mocked(submitProposal).mockRejectedValueOnce(new Error()).mockResolvedValueOnce(pending);
    render(<ExpenseProposals {...props} />);
    expect(screen.getByText("Loading proposals...")).toBeInTheDocument();
    expect(button("Propose expense")).toBeDisabled();
    fireEvent.click(await screen.findByText("Retry proposals"));
    await screen.findByText("No pending proposals.");
    fireEvent.click(button("Propose expense"));
    fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Taxi" } });
    fireEvent.change(screen.getByLabelText("Amount you paid (USD)"), { target: { value: "9.99" } });
    fireEvent.change(screen.getByLabelText("Notes (optional)"), { target: { value: "Arrival" } });
    expect(screen.getByRole("checkbox", { name: /Ari/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Dana/ }));
    fireEvent.click(button("Send proposal"));
    await screen.findByText(/Could not send/);
    expect(screen.getByLabelText("Expense name")).toHaveValue("Taxi");
    fireEvent.click(button("Send proposal"));
    await screen.findByText("Sent for captain review.");
    expect(submitProposal).toHaveBeenCalledTimes(2);
    expect(submitProposal).toHaveBeenCalledWith("trip", {
      title: "Taxi", total_amount: "9.99", currency_code: "USD", description: "Arrival",
      participant_ids: ["user-0", "user-1"], check_participant_order: true, request_id: expect.any(String),
    });
    expect(vi.mocked(submitProposal).mock.calls[0]).toEqual(vi.mocked(submitProposal).mock.calls[1]);
    expect(props.reloadDashboard).not.toHaveBeenCalled();
  });

  it("keeps an unsent proposal through Escape and a lookup, then asks before Cancel discards it", async () => {
    const visit = (shown: boolean, roster = members) => (
      <TripDraftsProvider>{shown && <ExpenseProposals {...props} members={roster} />}</TripDraftsProvider>
    );
    const view = render(visit(true));
    await screen.findByText("Taxi");
    fireEvent.click(button("Propose expense"));
    fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Bus" } });
    fireEvent.change(screen.getByLabelText("Amount you paid (USD)"), { target: { value: "15" } });
    fireEvent.change(screen.getByLabelText("Notes (optional)"), { target: { value: "Night bus" } });
    fireEvent.keyDown(screen.getByLabelText("Expense name"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    view.rerender(visit(false));
    // Jo left the trip while the payer looked something up.
    view.rerender(visit(true, members.slice(1)));
    await screen.findByText("Taxi");
    fireEvent.click(button("Resume proposal"));
    expect(screen.getByLabelText("Expense name")).toHaveValue("Bus");
    expect(screen.getByLabelText("Amount you paid (USD)")).toHaveValue("15");
    expect(screen.getByLabelText("Notes (optional)")).toHaveValue("Night bus");
    expect(screen.getByText(/A selected member left/)).toBeVisible();
    expect(button("Send proposal")).toBeDisabled();

    fireEvent.click(button("Cancel"));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(button("Propose expense"));
    expect(screen.getByLabelText("Expense name")).toHaveValue("");
    expect(submitProposal).not.toHaveBeenCalled();
  });

  it("requires review of a changed split without discarding an unsent proposal", async () => {
    const view = render(<ExpenseProposals {...props} />);
    await screen.findByText("Taxi");
    fireEvent.click(button("Propose expense"));
    fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Bus" } });
    fireEvent.change(screen.getByLabelText("Amount you paid (USD)"), { target: { value: "15" } });
    const remaining = members.slice(1);
    view.rerender(<ExpenseProposals {...props} members={remaining} />);
    expect(screen.queryByRole("checkbox", { name: /Jo/ })).toBeNull();
    expect(screen.getByText("Split equally (2 selected)")).toBeVisible();
    expect(button("Send proposal")).toBeDisabled();
    fireEvent.click(button("Use updated split"));
    vi.mocked(submitProposal).mockResolvedValueOnce(pending);
    fireEvent.click(button("Send proposal"));
    await screen.findByText("Sent for captain review.");
    expect(submitProposal).toHaveBeenCalledWith("trip", expect.objectContaining({
      title: "Bus", total_amount: "15", participant_ids: ["user-1", "user-2"],
    }));
  });

  it("keeps edits by user and toggles the current membership after a rejoin", async () => {
    vi.mocked(submitProposal).mockResolvedValueOnce(pending);
    const view = render(<ExpenseProposals {...props} />);
    await screen.findByText("Taxi");
    fireEvent.click(button("Propose expense"));
    fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Museum" } });
    fireEvent.change(screen.getByLabelText("Amount you paid (USD)"), { target: { value: "10.01" } });
    fireEvent.click(screen.getByText("Percentages"));
    const enter = (name: string, value: string) =>
      fireEvent.change(screen.getByLabelText(`Percentage for ${name}`), { target: { value } });
    enter("Jo", "25");
    enter("Ari", "37.50");
    enter("Dana", "37.49");
    expect(screen.getByText("0.01% left to assign.")).toBeVisible();

    const rejoined = { ...members[2], membership_id: "new-membership" };
    const renamed = { ...members[0], user: { ...members[0].user, display_name: "Jo Li" } };
    view.rerender(<ExpenseProposals {...props} members={[rejoined, members[1], renamed]} />);
    expect(button("Send proposal")).toBeDisabled();
    fireEvent.click(button("Use updated split"));
    const dana = screen.getByRole("checkbox", { name: /Dana/ });
    expect(dana).not.toBeChecked();
    fireEvent.click(dana);
    expect(screen.getByLabelText("Percentage for Jo Li")).toHaveValue("25");
    expect(screen.getByLabelText("Percentage for Dana")).toHaveValue("37.49");
    enter("Dana", "37.50");
    expect(screen.getByText("$3.76")).toBeVisible();
    fireEvent.click(button("Send proposal"));
    await screen.findByText("Sent for captain review.");
    expect(submitProposal).toHaveBeenCalledWith("trip", expect.objectContaining({
      participant_ids: ["user-2", "user-1", "user-0"], split_mode: "PERCENTAGE",
      split_values: [
        { user_id: "user-2", value: "37.50" },
        { user_id: "user-1", value: "37.50" },
        { user_id: "user-0", value: "25" },
      ],
    }));
  });

  it("keeps the original currency when the dashboard refreshes during entry", async () => {
    vi.mocked(submitProposal).mockRejectedValueOnce({
      response: { status: 409, data: { detail: "The trip currency changed." } },
    });
    const view = render(<ExpenseProposals {...props} />);
    await screen.findByText("Taxi");
    fireEvent.click(button("Propose expense"));
    fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Lunch" } });
    fireEvent.change(screen.getByLabelText("Amount you paid (USD)"), { target: { value: "100" } });
    view.rerender(<ExpenseProposals {...props} currencyCode="VND" />);
    fireEvent.click(button("Send proposal"));
    expect(submitProposal).toHaveBeenCalledWith("trip", expect.objectContaining({ currency_code: "USD" }));
    await screen.findByText("The trip currency changed.");
    expect(screen.getByLabelText("Amount you paid (USD)")).toHaveValue("100");
  });

  it("shows the actual split and permits rejection after a stale approval", async () => {
    vi.mocked(decideProposal).mockRejectedValueOnce({
      response: { status: 409, data: { detail: "Membership changed. Reject and resubmit." } },
    }).mockResolvedValueOnce({ ...pending, status: "REJECTED" });
    render(<ExpenseProposals {...props} captain userId="user-0" />);
    fireEvent.click(await screen.findByText("Taxi"));
    expect(screen.getByText("$4.99")).toBeVisible();
    expect(screen.getByText("$5.00")).toBeVisible();
    fireEvent.click(button("Approve and record payment"));
    expect(button("Reject proposal")).toBeDisabled();
    await screen.findByText(/Membership changed/);
    fireEvent.click(button("Reject proposal"));
    await screen.findByText("Rejected. Balances unchanged.");
    expect(decideProposal).toHaveBeenLastCalledWith("trip", "proposal", "REJECTED");
    expect(props.reloadDashboard).not.toHaveBeenCalled();
  });

  it("shows the decision time in the trip's zone", async () => {
    vi.mocked(listProposals).mockResolvedValue([{
      ...pending, status: "APPROVED", decided_by: members[0].user,
      decided_at: "2026-12-10T16:30:00Z", expense_id: "expense",
    }]);
    render(<ExpenseProposals {...props} timeZone="Asia/Tokyo" />);
    fireEvent.click(await screen.findByText("Taxi"));
    expect(screen.getByText(/Approved by Jo on 12\/11\/2026, 1:30:00 AM\./)).toBeVisible();
  });

  it("refreshes balances on approval and hides review actions while locked", async () => {
    vi.mocked(decideProposal).mockResolvedValueOnce({ ...pending, status: "APPROVED", expense_id: "expense" });
    const view = render(<ExpenseProposals {...props} captain userId="user-0" locked />);
    fireEvent.click(await screen.findByText("Taxi"));
    expect(screen.queryByText("Reject proposal")).not.toBeInTheDocument();
    view.rerender(<ExpenseProposals {...props} captain userId="user-0" />);
    fireEvent.click(button("Approve and record payment"));
    await waitFor(() => expect(props.reloadDashboard).toHaveBeenCalledTimes(1));
    expect(decideProposal).toHaveBeenCalledWith("trip", "proposal", "APPROVED");
  });

  it("re-reads private proposals when the trip reconciles, not on shared domain hints", async () => {
    const listeners = new Set<TripListener>();
    const notify = (domain: Parameters<TripListener>[0]) => act(async () => {
      listeners.forEach((listener) => listener(domain));
    });
    vi.mocked(listProposals).mockResolvedValueOnce([]).mockResolvedValue([pending]);
    render(<TripInvalidations.Provider value={listeners}><ExpenseProposals {...props} captain /></TripInvalidations.Provider>);
    await screen.findByText("No pending proposals.");
    await notify("timeline");
    await notify("checklist");
    expect(listProposals).toHaveBeenCalledTimes(1);
    await notify("all");
    await screen.findByText("Taxi");
    expect(listProposals).toHaveBeenCalledTimes(2);
  });

  it("restarts an in-flight proposal read when the trip reconciles", async () => {
    const listeners = new Set<TripListener>();
    const first = Promise.withResolvers<ExpenseProposal[]>();
    vi.mocked(listProposals).mockReturnValueOnce(first.promise).mockResolvedValueOnce([pending]);
    render(<TripInvalidations.Provider value={listeners}><ExpenseProposals {...props} captain /></TripInvalidations.Provider>);
    await waitFor(() => expect(listProposals).toHaveBeenCalledTimes(1));
    await act(async () => listeners.forEach((listener) => listener("all")));
    await screen.findByText("Taxi");
    await act(async () => first.resolve([]));
    expect(screen.getByText("Taxi")).toBeInTheDocument();
    expect(vi.mocked(listProposals).mock.calls[0][1].aborted).toBe(true);
  });

  it("clears trip content on a denied list read", async () => {
    vi.mocked(listProposals).mockRejectedValueOnce({ response: { status: 404 } });
    render(<TripPreviewProvider><ExpenseProposals {...props} /></TripPreviewProvider>);
    await screen.findByText(/Trip access lost/);
    expect(screen.queryByText("Propose expense")).not.toBeInTheDocument();
  });
});
