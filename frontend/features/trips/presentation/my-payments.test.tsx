import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import PaymentsPage from "@/app/(shell)/payments/page";
import type { MyPaymentsPage } from "@/features/trips/domain/expenses-types";
import { buildSettlementTransfer } from "@/features/trips/presentation/expenses-test-helpers";
import { MyPayments } from "@/features/trips/presentation/my-payments";

const api = vi.hoisted(() => ({
  getMyPayments: vi.fn(),
  markSettlementTransferSent: vi.fn(),
  confirmSettlementTransferReceived: vi.fn(),
}));

const auth = vi.hoisted(() => ({
  user: { id: "user-payer" } as { id: string } | null,
}));

vi.mock("@/features/trips/infrastructure/expenses-api", () => api);
vi.mock("@/features/auth/application/auth-context", () => ({
  useAuth: () => auth,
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("My payments", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    auth.user = { id: "user-payer" };
  });

  it("formats VND with one clear currency indicator in the list and confirmation", async () => {
    api.getMyPayments.mockResolvedValueOnce({
      count: 1,
      results: [{ ...payment, amount: "4230000.00", currency_code: "VND" }],
    });
    render(<MyPayments />);
    const article = await screen.findByRole("article");
    expect(article.textContent).toMatch(/4\.230\.000\s*₫/);
    expect(article.textContent).not.toMatch(/VND/i);

    fireEvent.click(screen.getByRole("button", { name: "I sent it" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toMatch(/4\.230\.000\s*₫/);
    expect(dialog.textContent).not.toMatch(/VND/i);
  });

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

  it("wraps the payments route in global-workspace", async () => {
    api.getMyPayments.mockResolvedValueOnce({ count: 0, results: [] });
    const { container } = render(<PaymentsPage />);
    expect(container.querySelector(".global-workspace")).not.toBeNull();
    expect(await screen.findByText(/No payments yet/)).toBeTruthy();
  });

  it("preserves rows during manual refresh and transient failure, disables stale actions, and recovers on retry", async () => {
    const firstRefresh = deferred<MyPaymentsPage>();
    const retryRefresh = deferred<MyPaymentsPage>();
    api.getMyPayments
      .mockResolvedValueOnce({ count: 1, results: [payment] })
      .mockReturnValueOnce(firstRefresh.promise)
      .mockReturnValueOnce(retryRefresh.promise);

    render(<MyPayments />);
    await screen.findByText("Beach weekend");

    const refreshButton = screen.getByRole("button", { name: "Refresh" });
    fireEvent.click(refreshButton);

    // Existing row stays visible while refresh is busy, and transfer actions are blocked.
    expect(screen.getByText("Beach weekend")).toBeTruthy();
    expect(refreshButton).toBeDisabled();
    expect(refreshButton).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText(/Refreshing payments/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "I sent it" })).toBeDisabled();

    // Transient refresh failure preserves the row, offers retry, and keeps stale actions blocked.
    await act(async () => {
      firstRefresh.reject({ response: { status: 503 } });
    });
    expect(await screen.findByText(/Could not refresh payments/)).toBeTruthy();
    expect(screen.getByText("Beach weekend")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I sent it" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();

    // Retry refreshes in place and re-enables actions on fresh data.
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("Beach weekend")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I sent it" })).toBeDisabled();

    await act(async () => {
      retryRefresh.resolve({
        count: 1,
        results: [{ ...payment, trip_name: "Beach weekend updated" }],
      });
    });
    expect(await screen.findByText("Beach weekend updated")).toBeTruthy();
    expect(screen.queryByText(/Could not refresh payments/)).toBeNull();
    expect(screen.getByRole("button", { name: "I sent it" })).toBeEnabled();
  });

  it.each([
    ["soft auth refresh failure", { response: { status: 401, data: { code: "refresh_auth_soft_failed" } } }],
    ["throttled refresh", { response: { status: 429 } }],
  ])("preserves rows with retry on %s", async (_label, error) => {
    api.getMyPayments
      .mockResolvedValueOnce({ count: 1, results: [payment] })
      .mockRejectedValueOnce(error);

    render(<MyPayments />);
    await screen.findByText("Beach weekend");

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(/Could not refresh payments/)).toBeTruthy();
    expect(screen.getByText("Beach weekend")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "I sent it" })).toBeDisabled();
  });

  it.each([
    ["confirmed 401", { response: { status: 401 } }],
    ["session_expired 401", { response: { status: 401, data: { code: "session_expired" } } }],
    ["403 access denied", { response: { status: 403 } }],
    ["404 payments unavailable", { response: { status: 404 } }],
  ])("clears existing rows on %s during refresh", async (_label, error) => {
    api.getMyPayments
      .mockResolvedValueOnce({ count: 1, results: [payment] })
      .mockRejectedValueOnce(error);

    render(<MyPayments />);
    await screen.findByText("Beach weekend");

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(/Payments are unavailable right now/)).toBeTruthy();
    expect(screen.queryByText("Beach weekend")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
  });

  it("clears existing rows on confirmed auth loss during transfer confirmation", async () => {
    api.getMyPayments.mockResolvedValueOnce({ count: 1, results: [payment] });
    api.markSettlementTransferSent.mockRejectedValueOnce({ response: { status: 401 } });

    render(<MyPayments />);
    await screen.findByText("Beach weekend");
    confirm("I sent it");

    expect(await screen.findByText(/Payments are unavailable right now/)).toBeTruthy();
    expect(screen.queryByText("Beach weekend")).toBeNull();
    expect(api.getMyPayments).toHaveBeenCalledTimes(1);
  });

  it("clears previous account rows on sign-out and account switch", async () => {
    api.getMyPayments
      .mockResolvedValueOnce({ count: 1, results: [payment] })
      .mockResolvedValueOnce({
        count: 1,
        results: [{ ...payment, id: "transfer-2", trip_name: "Mountain trek" }],
      });

    const { rerender } = render(<MyPayments />);
    await screen.findByText("Beach weekend");

    auth.user = null;
    rerender(<MyPayments />);
    expect(screen.queryByText("Beach weekend")).toBeNull();

    auth.user = { id: "user-other" };
    rerender(<MyPayments />);
    expect(screen.queryByText("Beach weekend")).toBeNull();
    expect(await screen.findByText("Mountain trek")).toBeTruthy();
  });

  it("ignores a late confirmation completion after switching directly to another account", async () => {
    const pendingPost = deferred<typeof payment>();
    api.getMyPayments
      .mockResolvedValueOnce({ count: 1, results: [payment] })
      .mockResolvedValueOnce({
        count: 1,
        results: [{ ...payment, id: "transfer-b", trip_name: "Account B trip" }],
      });
    api.markSettlementTransferSent.mockReturnValueOnce(pendingPost.promise);

    const { rerender } = render(<MyPayments />);
    await screen.findByText("Beach weekend");
    confirm("I sent it");

    // Switch directly from A to B while A's POST is still in flight.
    auth.user = { id: "user-b" };
    rerender(<MyPayments />);
    expect(await screen.findByText("Account B trip")).toBeTruthy();
    expect(screen.queryByText("Beach weekend")).toBeNull();

    // Resolving A's stale POST must not trigger a reload or corrupt B's list.
    await act(async () => {
      pendingPost.resolve({ ...payment, payer_marked_sent_at: "2026-05-01T12:30:00Z" });
    });
    expect(screen.getByText("Account B trip")).toBeTruthy();
    expect(api.getMyPayments).toHaveBeenCalledTimes(2);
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

  it("falls back to page 1 when a reopened settlement empties page 2 while keeping the stale notice", async () => {
    const page2Payment = { ...payment, id: "transfer-11", trip_name: "Reopened trip" };
    api.getMyPayments
      .mockResolvedValueOnce({ count: 11, results: [payment] })
      .mockResolvedValueOnce({ count: 11, results: [page2Payment] })
      .mockResolvedValueOnce({ count: 1, results: [] })
      .mockResolvedValueOnce({ count: 1, results: [payment] });
    api.markSettlementTransferSent.mockRejectedValueOnce({ response: { status: 404 } });

    render(<MyPayments />);
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByText("Reopened trip");
    confirm("I sent it");

    expect(await screen.findByText(/no longer available/)).toBeTruthy();
    expect(await screen.findByText("Beach weekend")).toBeTruthy();
    expect(screen.queryByText("Reopened trip")).toBeNull();
    expect(api.getMyPayments).toHaveBeenLastCalledWith(0, 10, expect.any(AbortSignal));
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

  it("withholds pre-action rows when a post-action uncertain recheck fails until retry succeeds", async () => {
    api.getMyPayments
      .mockResolvedValueOnce({ count: 1, results: [payment] })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        count: 1,
        results: [{ ...payment, payer_marked_sent_at: "2026-05-01T12:30:00Z" }],
      });
    api.markSettlementTransferSent.mockRejectedValueOnce(new Error("lost response"));

    render(<MyPayments />);
    await screen.findByText("Beach weekend");
    confirm("I sent it");

    expect(await screen.findByText(/couldn't verify/)).toBeTruthy();
    expect(await screen.findByText(/Could not refresh payments to verify/)).toBeTruthy();
    expect(screen.queryByText("Beach weekend")).toBeNull();
    expect(screen.queryByRole("button", { name: "I sent it" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Sent. Waiting for receipt.")).toBeTruthy();
    expect(screen.queryByText(/couldn't verify/)).toBeNull();
    expect(screen.queryByRole("button", { name: "I sent it" })).toBeNull();
  });

  it("distinguishes a failed post-success reload from a failed action", async () => {
    api.getMyPayments
      .mockResolvedValueOnce({ count: 1, results: [payment] })
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce({
        count: 1,
        results: [{ ...payment, payer_marked_sent_at: "2026-05-01T12:30:00Z" }],
      });
    api.markSettlementTransferSent.mockResolvedValueOnce({
      ...payment,
      payer_marked_sent_at: "2026-05-01T12:30:00Z",
    });

    render(<MyPayments />);
    await screen.findByText("Beach weekend");
    confirm("I sent it");

    expect(await screen.findByText(/Your payment update was saved, but we couldn't refresh the list/)).toBeTruthy();
    expect(screen.queryByText("Beach weekend")).toBeNull();
    expect(screen.queryByRole("button", { name: "I sent it" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Sent. Waiting for receipt.")).toBeTruthy();
  });

  it("clears the previous page during pagination and lets the user recover on a failed page load", async () => {
    api.getMyPayments
      .mockResolvedValueOnce({ count: 11, results: [payment] })
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce({ count: 11, results: [payment] });

    render(<MyPayments />);
    await screen.findByText("Beach weekend");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText(/Could not load payments/)).toBeTruthy();
    expect(screen.queryByText("Beach weekend")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to first page" }));
    expect(await screen.findByText("Beach weekend")).toBeTruthy();
    expect(api.getMyPayments).toHaveBeenLastCalledWith(0, 10, expect.any(AbortSignal));
  });
});
