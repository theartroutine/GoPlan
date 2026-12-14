import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { getViewerMoney } from "@/features/trips/domain/expense-overview";
import {
  buildExpenseDashboardResponse,
  buildExpenseSummary,
  buildSettlementTransfer,
  buildTripSettlement,
} from "@/features/trips/presentation/expenses-test-helpers";
import { ExpenseYourMoney } from "@/features/trips/presentation/expense-your-money";

const balance = (held: string) => ({ personal: "−60.333 ₫", held, net: "−60.333 ₫", netLabel: "Estimated net", progress: [] });

describe("ExpenseYourMoney", () => {
  it("names the viewer's position and explains it only when they hold group money", () => {
    const money = getViewerMoney(
      buildExpenseDashboardResponse({ member_balances: { me: { balance: "-60333" } } }),
      "me",
    );
    const { rerender } = render(<ExpenseYourMoney money={money} balance={balance("0 ₫")} finalized={false} />);

    const card = screen.getByRole("region", { name: "You'd pay" });
    expect(within(card).getByText(/^60\.333\s*₫$/)).not.toBeNull();
    expect(within(card).queryByText("You paid minus your share")).toBeNull();
    expect(within(card).getByText("Estimate until the group settles up.")).not.toBeNull();

    rerender(<ExpenseYourMoney money={money} balance={balance("200.000 ₫")} finalized={false} />);
    expect(within(card).getByText("You paid minus your share")).not.toBeNull();
    expect(within(card).getByText("Group money you hold")).not.toBeNull();
  });

  it("shows how much of a finalized amount is done", () => {
    const money = getViewerMoney(buildExpenseDashboardResponse({
      summary: buildExpenseSummary({ paid_amount: "1200000.00", missing_amount: "0.00" }),
      member_balances: { "user-payer": { balance: "-300000" } },
      settlement: buildTripSettlement({
        transfers: [buildSettlementTransfer({ payer_marked_sent_at: "2026-05-01T12:30:00Z" })],
      }),
    }), "user-payer");
    render(<ExpenseYourMoney money={money} balance={null} finalized />);

    const card = screen.getByRole("region", { name: "Awaiting confirmation" });
    expect(within(card).getByText("awaiting confirmation")).not.toBeNull();
    expect(within(card).queryByText(/Estimate/)).toBeNull();
  });
});
