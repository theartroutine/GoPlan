import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { bffCancelTrip, bffCompleteTrip, bffStartTrip } from "@/features/trips/infrastructure/trips-api";

import { OverviewActionStrip } from "./overview-action-strip";

vi.mock("@/features/trips/infrastructure/trips-api", () => ({
  bffCancelTrip: vi.fn(),
  bffStartTrip: vi.fn(),
  bffCompleteTrip: vi.fn(),
}));

const refresh = vi.fn(async () => {});
const props = { tripId: "trip-1", role: "CAPTAIN", status: "PLANNING", refresh } as const;

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

describe("OverviewActionStrip", () => {
  beforeEach(() => vi.clearAllMocks());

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

  it("links to Expenses on a settlement conflict and allows completion on a later attempt", async () => {
    vi.mocked(bffCompleteTrip).mockRejectedValueOnce({
      isAxiosError: true, response: { status: 409, data: { error_code: "SETTLEMENT_REQUIRED" } },
    });
    render(<OverviewActionStrip {...props} status="ONGOING" />);
    click("Complete trip");
    expect(screen.getByText(/cannot be undone/i)).toBeInTheDocument();
    click("Yes, complete");
    expect(await screen.findByRole("alert")).toHaveTextContent(/finalize/i);
    expect(screen.getByRole("link", { name: "Go to Expenses" })).toHaveAttribute("href", "/trips/trip-1/expenses");
    expect(refresh).not.toHaveBeenCalled();
    click("Not now");
    click("Complete trip");
    expect(screen.queryByRole("alert")).toBeNull();
    click("Yes, complete");
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(bffCompleteTrip).toHaveBeenCalledWith("trip-1");
  });

  it.each([403, 404, 409])("reloads permissions and status after a %i", async (status) => {
    vi.mocked(bffStartTrip).mockRejectedValueOnce({ isAxiosError: true, response: { status } });
    render(<OverviewActionStrip {...props} />);
    click("Start trip");
    click("Yes, start");
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(screen.queryByRole("alertdialog")).toBeNull();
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
