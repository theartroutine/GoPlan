import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { bffCancelTrip, bffCompleteTrip, bffGetTripCloseOut, bffStartTrip } from "@/features/trips/infrastructure/trips-api";

import { OverviewActionStrip } from "./overview-action-strip";

vi.mock("@/features/trips/infrastructure/trips-api", () => ({
  bffCancelTrip: vi.fn(),
  bffStartTrip: vi.fn(),
  bffCompleteTrip: vi.fn(),
  bffGetTripCloseOut: vi.fn(),
}));

const refresh = vi.fn(async () => {});
const props = { tripId: "trip-1", role: "CAPTAIN", status: "PLANNING", refresh } as const;
const review = {
  revision: "a".repeat(64), currency_code: "USD", total_amount: "0.00", missing_amount: "0.00",
  expense_count: 0, settlement_finalized: false, pending_proposals: 0, pending_invitations: 0,
  unsent: 0, awaiting_receipt: 0, activities: { done: 1, total: 3 }, tasks: { done: 0, total: 2 },
};

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

describe("OverviewActionStrip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(bffGetTripCloseOut).mockResolvedValue(review);
  });

  it.each(["PLANNING", "ONGOING", "COMPLETED", "CANCELLED"] as const)(
    "hides captain controls for members and terminal trips (%s)",
    (status) => {
      const { container, rerender } = render(
        <OverviewActionStrip {...props} role="MEMBER" status={status} />,
      );
      expect(container.firstChild).toBeNull();
      rerender(<OverviewActionStrip {...props} status={status} />);
      if (status === "COMPLETED" || status === "CANCELLED") {
        expect(container.firstChild).toBeNull();
        return;
      }
      expect(screen.getByRole("link", { name: "Edit trip" })).toHaveAttribute("href", "/trips/trip-1/edit");
      expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
        status === "PLANNING" ? "Start trip" : "Complete trip",
        "Cancel trip",
      ]);
    },
  );

  it("waits for confirmation, prevents duplicate starts and refreshes on success", async () => {
    let finish = () => {};
    vi.mocked(bffStartTrip).mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    render(<OverviewActionStrip {...props} />);
    click("Start trip");
    expect(bffStartTrip).not.toHaveBeenCalled();
    click("Yes, start");
    const pending = screen.getByRole("button", { name: "Starting…" });
    expect(pending).toBeDisabled();
    fireEvent.keyDown(pending, { key: "Escape" });
    fireEvent.click(pending);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(bffStartTrip).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });

  it("opens a fresh review, cancels slow reads and retries without completing", async () => {
    const pending = Promise.withResolvers<typeof review>();
    vi.mocked(bffGetTripCloseOut).mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error("offline"));
    render(<OverviewActionStrip {...props} status="ONGOING" />);
    expect(bffGetTripCloseOut).not.toHaveBeenCalled();
    click("Complete trip");
    expect(screen.getByRole("status")).toHaveTextContent("Checking");
    expect(screen.queryByText("Yes, complete")).toBeNull();
    click("Not now");
    expect(vi.mocked(bffGetTripCloseOut).mock.calls[0][1].aborted).toBe(true);
    click("Complete trip");
    await screen.findByRole("alert");
    await act(async () => pending.resolve(review));
    expect(screen.queryByText("Yes, complete")).toBeNull();
    click("Reload review");
    await screen.findByText("No expenses to settle");
    click("Not now");
    expect(bffCompleteTrip).not.toHaveBeenCalled();
  });

  it("distinguishes missing costs from optional work and links to each resolution", async () => {
    vi.mocked(bffGetTripCloseOut).mockResolvedValueOnce({
      ...review, expense_count: 2, total_amount: "30.00", missing_amount: "1.23", pending_proposals: 1,
    });
    render(<OverviewActionStrip {...props} status="ONGOING" />);
    click("Complete trip");
    expect(await screen.findByRole("alert")).toHaveTextContent("$1.23");
    expect(screen.queryByText("Yes, complete")).toBeNull();
    expect(screen.getByText(/1 pending proposal will/)).toBeVisible();
    expect(screen.getByText("1 of 3 activities done")).toBeVisible();
    expect(screen.getByText("0 of 2 tasks done")).toBeVisible();
    for (const [name, path] of [
      ["Go to Expenses", "expenses?filter=missing"], ["Review proposals", "expenses#proposals"],
      ["Expense report", "expenses/report"], ["Itinerary", "timeline"], ["Checklist", "checklist"],
      ["Open Memories", "memories"], ["Trip photos", "photos"],
    ]) {
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", `/trips/trip-1/${path}`);
    }
    expect(bffCompleteTrip).not.toHaveBeenCalled();
  });

  it.each([
    [0, false, 0, "View expenses"],
    [1, true, 0, "View expenses"],
    [1, true, 1, "View transfers"],
  ] as const)("keeps a direct expense path with %s expenses, finalized=%s and %s transfers due",
    async (expense_count, settlement_finalized, unsent, name) => {
      vi.mocked(bffGetTripCloseOut).mockResolvedValueOnce({ ...review, expense_count, settlement_finalized, unsent });
      render(<OverviewActionStrip {...props} status="ONGOING" />);
      click("Complete trip");
      expect(await screen.findByRole("link", { name })).toHaveAttribute("href", "/trips/trip-1/expenses");
      expect(screen.getByRole("button", { name: "Yes, complete" })).toBeEnabled();
    });

  it("requires a new review on stale state and prevents duplicate completion", async () => {
    const next = { ...review, revision: "b".repeat(64), pending_proposals: 2 };
    const complete = Promise.withResolvers<void>();
    vi.mocked(bffGetTripCloseOut).mockResolvedValueOnce(review).mockResolvedValueOnce(next);
    vi.mocked(bffCompleteTrip).mockRejectedValueOnce({
      response: { status: 409, data: { error_code: "CLOSE_OUT_CHANGED" } },
    }).mockReturnValueOnce(complete.promise);
    render(<OverviewActionStrip {...props} status="ONGOING" />);
    click("Complete trip");
    fireEvent.click(await screen.findByText("Yes, complete"));
    expect(await screen.findByRole("alert")).toHaveTextContent("trip changed");
    expect(screen.queryByText("Yes, complete")).toBeNull();
    click("Reload review");
    await screen.findByText(/2 pending proposals/);
    click("Yes, complete");
    expect(screen.getByText("Not now")).toBeDisabled();
    expect(bffCompleteTrip).toHaveBeenCalledTimes(2);
    expect(bffCompleteTrip).toHaveBeenLastCalledWith("trip-1", next.revision);
    await act(async () => complete.resolve());
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("links to Expenses on a settlement conflict and allows completion on a later attempt", async () => {
    vi.mocked(bffCompleteTrip).mockRejectedValueOnce({
      isAxiosError: true, response: { status: 409, data: { error_code: "SETTLEMENT_REQUIRED" } },
    });
    render(<OverviewActionStrip {...props} status="ONGOING" />);
    click("Complete trip");
    expect(screen.getByText(/cannot be undone/i)).toBeInTheDocument();
    fireEvent.click(await screen.findByText("Yes, complete"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/finalize/i);
    expect(screen.getByRole("link", { name: "Go to Expenses" })).toHaveAttribute("href", "/trips/trip-1/expenses");
    expect(refresh).not.toHaveBeenCalled();
    click("Not now");
    click("Complete trip");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(await screen.findByText("Yes, complete"));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(bffCompleteTrip).toHaveBeenCalledWith("trip-1", review.revision);
  });

  it.each([403, 404, 409])("reloads permissions and status after a %i", async (status) => {
    vi.mocked(bffStartTrip).mockRejectedValueOnce({ isAxiosError: true, response: { status } });
    render(<OverviewActionStrip {...props} />);
    click("Start trip");
    click("Yes, start");
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("reuses the start retry key after a timeout and gets a new one after an answer", async () => {
    vi.mocked(bffStartTrip)
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 504 } })
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409 } });
    render(<OverviewActionStrip {...props} />);
    click("Start trip");
    click("Yes, start");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not start the trip. Please try again.");
    click("Yes, start");
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    click("Start trip");
    vi.mocked(bffStartTrip).mockResolvedValueOnce();
    click("Yes, start");
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    const keys = vi.mocked(bffStartTrip).mock.calls.map(([tripId, key]) => [tripId, key]);
    expect(keys[0]).toEqual(["trip-1", expect.any(String)]);
    expect(keys[1]).toEqual(keys[0]);
    expect(keys[2][1]).not.toBe(keys[0][1]);
  });

  it("keeps cancellation open for retry on a transient failure", async () => {
    vi.mocked(bffCancelTrip).mockRejectedValueOnce(new Error("failed"));
    render(<OverviewActionStrip {...props} />);
    click("Cancel trip");
    click("Yes, cancel");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not cancel the trip. Please try again.");
    expect(refresh).not.toHaveBeenCalled();
    click("Yes, cancel");
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });
});
