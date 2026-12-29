import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getViewerMoney } from "@/features/trips/domain/expense-overview";
import {
  buildExpenseDashboardResponse,
  buildExpenseSummary,
  buildSettlementTransfer,
  buildTripSettlement,
} from "@/features/trips/presentation/expenses-test-helpers";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";

const expensesApiMock = vi.hoisted(() => ({
  markSettlementTransferSent: vi.fn(),
  confirmSettlementTransferReceived: vi.fn(),
}));

vi.mock("@/features/trips/infrastructure/expenses-api", () => expensesApiMock);

import { ExpenseTransfers } from "@/features/trips/presentation/expense-transfers";

const paid = buildExpenseSummary({ paid_amount: "1200000.00", missing_amount: "0.00" });

function moneyView(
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
  return (
    <ExpenseTransfers
      mine={money.mine}
      others={money.others}
      tripId="trip-1"
      refreshing={false}
      onChanged={onChanged}
    />
  );
}

function renderMoney(...args: Parameters<typeof moneyView>) {
  return render(moneyView(...args));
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

  it("keeps a receipt locked across reordering and reinsertion until the reload finishes", async () => {
    const first = buildSettlementTransfer({ payer_marked_sent_at: "2026-05-01T12:30:00Z" });
    const second = { ...first, id: "transfer-2", payer: { ...first.payer, id: "other-payer" } };
    const post = Promise.withResolvers<void>();
    const reload = Promise.withResolvers<void>();
    const onChanged = vi.fn(() => reload.promise);
    const receive = expensesApiMock.confirmSettlementTransferReceived;
    receive.mockReturnValueOnce(post.promise);
    const view = (rows: typeof first[]) => moneyView(rows, "user-recipient", onChanged);
    const buttons = () => screen.getAllByRole("button", { name: "I received it" });
    const { rerender } = render(view([first, second]));

    fireEvent.click(buttons()[0]);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    rerender(view([second, first]));
    expect(buttons()[1]).toBeDisabled();
    rerender(view([second]));
    rerender(view([second, { ...first }]));
    expect(buttons()[0]).toBeEnabled();
    expect(buttons()[1]).toBeDisabled();
    fireEvent.click(buttons()[1]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(receive).toHaveBeenCalledExactlyOnceWith("trip-1", first.id);

    await act(async () => post.reject(new Error("Lost response")));
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(buttons()[1]).toBeDisabled();
    const [other, failed] = screen.getAllByRole("listitem");
    expect(within(other).queryByRole("alert")).toBeNull();
    expect(within(failed).getByRole("alert")).toHaveTextContent("Could not update the transfer.");
    rerender(view([second, { ...first, recipient_confirmed_at: "2026-05-01T12:35:00Z" }]));
    await act(async () => reload.resolve());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Received")).toBeInTheDocument();
    expect(buttons()).toHaveLength(1);
  });

  it("checks denied writes and reloads using the current trip callbacks", async () => {
    const denied = vi.fn();
    const reload = vi.fn();
    const transfer = buildSettlementTransfer();
    const { rerender } = render(
      <TripPreviewProvider>{moneyView([transfer], "user-payer")}</TripPreviewProvider>,
    );
    rerender(
      <TripPreviewProvider onRoleDenied={denied}>
        {moneyView([transfer], "user-payer", reload)}
      </TripPreviewProvider>,
    );
    expensesApiMock.markSettlementTransferSent.mockRejectedValueOnce({
      response: { status: 403, data: { error_code: "NOT_CAPTAIN" } },
    });
    fireEvent.click(screen.getByRole("button", { name: "I sent it" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(denied).toHaveBeenCalledTimes(1));
    expect(reload).toHaveBeenCalledTimes(1);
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
