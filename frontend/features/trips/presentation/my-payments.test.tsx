import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildSettlementTransfer } from "@/features/trips/presentation/expenses-test-helpers";
import { MyPayments } from "@/features/trips/presentation/my-payments";

const api = vi.hoisted(() => ({
  getMyPayments: vi.fn(),
  markSettlementTransferSent: vi.fn(),
  confirmSettlementTransferReceived: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/expenses-api", () => api);
vi.mock("@/features/auth/application/auth-context", () => ({
  useAuth: () => ({ user: { id: "user-payer" } }),
}));

const payment = {
  ...buildSettlementTransfer(),
  trip_id: "trip-1",
  trip_name: "Beach weekend",
  currency_code: "VND",
};

function confirm(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
}

describe("My payments", () => {
  beforeEach(() => vi.resetAllMocks());

  it.each(["USD", "SGD"])("identifies %s in the list and confirmation", async (currency) => {
    api.getMyPayments.mockResolvedValueOnce({
      count: 1,
      results: [{ ...payment, currency_code: currency, amount: "100.00" }],
    });
    render(<MyPayments />);
    expect((await screen.findByRole("article")).textContent).toContain(currency);
    fireEvent.click(screen.getByRole("button", { name: "I sent it" }));
    expect(screen.getByRole("alertdialog").textContent).toContain(currency);
  });

  it("retries loading and drops a stale payment when the settlement is reopened", async () => {
    api.getMyPayments.mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce({ count: 1, results: [payment] })
      .mockResolvedValueOnce({ count: 0, results: [] });
    api.markSettlementTransferSent.mockRejectedValueOnce({ response: { status: 404 } });

    render(<MyPayments />);
    expect(screen.getByText(/Loading payments/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByText("Beach weekend");
    confirm("I sent it");
    expect(api.markSettlementTransferSent).toHaveBeenCalledWith("trip-1", "transfer-1");
    expect(await screen.findByText(/no longer available/)).toBeTruthy();
    expect(await screen.findByText(/No payments yet/)).toBeTruthy();
    expect(screen.queryByText("Beach weekend")).toBeNull();
  });

  it("refreshes the current page after confirming an incoming payment", async () => {
    const incoming = {
      ...payment,
      payer: payment.recipient,
      recipient: payment.payer,
      payer_marked_sent_at: "2026-05-01T12:30:00Z",
    };
    api.getMyPayments.mockResolvedValueOnce({ count: 11, results: [payment] })
      .mockResolvedValueOnce({ count: 11, results: [incoming] })
      .mockResolvedValueOnce({
        count: 11,
        results: [{ ...incoming, recipient_confirmed_at: "2026-05-02T12:30:00Z" }],
      });

    render(<MyPayments />);
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByRole("button", { name: "I received it" });
    expect(screen.queryByRole("button", { name: "I sent it" })).toBeNull();
    confirm("I received it");
    expect(api.confirmSettlementTransferReceived).toHaveBeenCalledWith("trip-1", "transfer-1");
    await screen.findByText("Received");
    expect(api.getMyPayments).toHaveBeenLastCalledWith(10, 10, expect.any(AbortSignal));
    expect(screen.queryByRole("button", { name: "I received it" })).toBeNull();
  });

  it("rechecks an uncertain update and allows a retry only after the list reloads", async () => {
    api.getMyPayments.mockResolvedValue({ count: 1, results: [payment] });
    api.markSettlementTransferSent.mockRejectedValueOnce(new Error());

    render(<MyPayments />);
    await screen.findByText("Beach weekend");
    confirm("I sent it");
    await screen.findByText(/couldn't verify/);
    await waitFor(() => expect(api.getMyPayments).toHaveBeenCalledTimes(2));
    confirm("I sent it");
    expect(api.markSettlementTransferSent).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(api.getMyPayments).toHaveBeenCalledTimes(3));
  });
});
