import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getViewerMoney } from "@/features/trips/domain/expense-overview";
import {
  buildExpenseDashboardResponse,
  buildExpenseSummary,
  buildSettlementTransfer,
  buildTripSettlement,
} from "@/features/trips/presentation/expenses-test-helpers";

const expensesApiMock = vi.hoisted(() => ({
  markSettlementTransferSent: vi.fn(),
  confirmSettlementTransferReceived: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/expenses-api", () => expensesApiMock);

import { ExpenseTransfers } from "@/features/trips/presentation/expense-transfers";

const paid = buildExpenseSummary({ paid_amount: "1200000.00", missing_amount: "0.00" });

function renderMoney(
  transfers: ReturnType<typeof buildSettlementTransfer>[],
  userId: string,
  onChanged = vi.fn(),
) {
  const dashboard = buildExpenseDashboardResponse({
    summary: paid,
    member_balances: { "user-payer": { balance: "-300000" }, "user-recipient": { balance: "300000" } },
    settlement: buildTripSettlement({ transfers }),
  });
  const money = getViewerMoney(dashboard, userId);
  return render(
    <ExpenseTransfers
      mine={money.mine}
      others={money.others}
      tripId="trip-1"
      refreshing={false}
      onChanged={onChanged}
    />,
  );
}

describe("ExpenseTransfers", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("lets the payer mark a transfer sent and reloads", async () => {
    const onChanged = vi.fn();
    expensesApiMock.markSettlementTransferSent.mockResolvedValueOnce(buildSettlementTransfer());
    renderMoney([buildSettlementTransfer()], "user-payer", onChanged);

    fireEvent.click(screen.getByRole("button", { name: "I sent it" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => {
      expect(expensesApiMock.markSettlementTransferSent).toHaveBeenCalledWith("trip-1", "transfer-1");
      expect(onChanged).toHaveBeenCalledTimes(1);
    });
  });

  it("lets the recipient confirm only once the payer marked it sent", async () => {
    const { unmount } = renderMoney([buildSettlementTransfer()], "user-recipient");
    expect(screen.queryByRole("button", { name: "I received it" })).toBeNull();
    expect(screen.getByText("Not sent")).not.toBeNull();
    unmount();

    expensesApiMock.confirmSettlementTransferReceived.mockResolvedValueOnce(buildSettlementTransfer());
    renderMoney([buildSettlementTransfer({ payer_marked_sent_at: "2026-05-01T12:30:00Z" })], "user-recipient");
    expect(screen.getByText("Sent")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "I received it" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => {
      expect(expensesApiMock.confirmSettlementTransferReceived).toHaveBeenCalledWith("trip-1", "transfer-1");
    });
  });

  it("shows an inline error and reloads when an action fails", async () => {
    const onChanged = vi.fn();
    expensesApiMock.markSettlementTransferSent.mockRejectedValueOnce(new Error("Network error"));
    renderMoney([buildSettlementTransfer()], "user-payer", onChanged);

    fireEvent.click(screen.getByRole("button", { name: "I sent it" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    expect(await screen.findByText("Could not update the transfer. Try again later.")).not.toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("keeps an in-flight transfer disabled while another is submitted", () => {
    expensesApiMock.markSettlementTransferSent.mockImplementation(() => new Promise(() => {}));
    renderMoney([
      buildSettlementTransfer({ id: "transfer-a" }),
      buildSettlementTransfer({
        id: "transfer-b",
        recipient: { id: "user-recipient-b", display_name: "Second Recipient", identify_tag: "@second" },
      }),
    ], "user-payer");

    const [first, second] = screen.getAllByRole("button", { name: "I sent it" });
    expect(first).toHaveAccessibleDescription(/Recipient User.*300\.000/);
    expect(second).toHaveAccessibleDescription(/Second Recipient.*300\.000/);
    fireEvent.click(first);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    fireEvent.click(second);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    expect(first.hasAttribute("disabled")).toBe(true);
    fireEvent.click(first);
    expect(expensesApiMock.markSettlementTransferSent).toHaveBeenCalledTimes(2);
  });

  it("tells two recipients with the same name apart by their tag", () => {
    renderMoney([
      buildSettlementTransfer({
        id: "transfer-a",
        recipient: { id: "an-hn", display_name: "An", identify_tag: "@an.hn" },
      }),
      buildSettlementTransfer({
        id: "transfer-b",
        recipient: { id: "an-sg", display_name: "An", identify_tag: "@an.sg" },
      }),
    ], "user-payer");

    const [first, second] = screen.getAllByRole("button", { name: "I sent it" });
    expect(first).toHaveAccessibleDescription(/An @an\.hn.*300\.000/);
    expect(second).toHaveAccessibleDescription(/An @an\.sg.*300\.000/);
    fireEvent.click(second);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("You are confirming that you sent money to An @an.sg.");
  });

  it("counts distinct people across all rows, including people without tags", () => {
    const payer = { id: "linh", display_name: "Linh", identify_tag: "@linh" };
    renderMoney([
      buildSettlementTransfer({
        id: "transfer-a",
        payer,
        recipient: { id: "an-sg", display_name: "An", identify_tag: null },
      }),
      buildSettlementTransfer({
        id: "transfer-b",
        recipient: { id: "an-hn", display_name: "An", identify_tag: "@an.hn" },
      }),
      buildSettlementTransfer({ id: "transfer-c", payer: { ...payer } }),
    ], "user-payer");

    const [mine, first, second] = screen.getAllByRole("listitem");
    const send = within(mine).getByRole("button", { name: "I sent it" });
    expect(send).toHaveAccessibleDescription(/You.*to An @an\.hn.*300\.000/);
    expect(within(first).getByText("An")).not.toBeNull();
    expect(within(first).getByText("Linh")).not.toBeNull();
    expect(within(second).getByText("Linh")).not.toBeNull();
    fireEvent.click(send);
    expect(screen.getByRole("alertdialog")).toHaveAccessibleDescription(/sent money to An @an\.hn\./);
  });

  it("lists other people's transfers without actions and counts what was received", () => {
    renderMoney([
      buildSettlementTransfer({ recipient_confirmed_at: "2026-05-01T12:35:00Z", payer_marked_sent_at: "2026-05-01T12:30:00Z" }),
    ], "user-captain");

    const transfers = screen.getByRole("region", { name: "Settlement transfer list" });
    expect(within(transfers).getByText("1 of 1 received")).not.toBeNull();
    expect(within(transfers).getByText("Payer User")).not.toBeNull();
    expect(within(transfers).getByText("Received")).not.toBeNull();
    expect(within(transfers).queryByRole("button")).toBeNull();
  });

  it("says when no transfers are needed", () => {
    renderMoney([], "user-payer");

    expect(screen.getByText("No transfers needed. Everyone is even.")).not.toBeNull();
  });
});
