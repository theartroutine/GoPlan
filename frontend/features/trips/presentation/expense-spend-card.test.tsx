import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { getSpendSummary } from "@/features/trips/domain/expense-overview";

import { amountWidth, ExpenseLedgerFooter, ExpenseSpendCard } from "./expense-spend-card";
import { buildExpenseDashboardResponse, buildExpenseSummary } from "./expenses-test-helpers";

function summary(budget: string | null, missing = "1010000", surplus = "0") {
  return getSpendSummary(buildExpenseDashboardResponse({
    budget_estimate: budget,
    summary: buildExpenseSummary({
      total_amount: "4230000",
      paid_amount: "3220000",
      missing_amount: missing,
      surplus_amount: surplus,
    }),
  }), 3);
}

// Widths measured in Chromium with the bundled semibold font and tight tracking.
it.each([["$999.99", 4.25], ["1.586.250 ₫", 5.68], ["US$1,234.56", 6.26]])(
  "reserves enough width to keep %s in one piece",
  (amount, measured) => {
    const [ems] = Object.values(amountWidth(amount));
    expect(Number(ems)).toBeGreaterThanOrEqual(measured);
    expect(Number(ems)).toBeLessThan(measured * 1.2);
  },
);

describe("ExpenseSpendCard", () => {
  it("measures spending against the budget", () => {
    render(<ExpenseSpendCard summary={summary("12000000")} budgetHref={null} />);

    expect(screen.getByText(/^4\.230\.000\s*₫$/)).not.toBeNull();
    expect(screen.getByRole("region", { name: "Expense summary" })).toHaveTextContent(/of 12\.000\.000\s*₫ budget/);
    expect(screen.getByText(/7\.770\.000\s*₫ left/)).not.toBeNull();
    expect(screen.getByRole("meter", { name: "Budget used" })).toHaveAttribute("aria-valuenow", "35.25");
  });

  it("says how far over a zero budget the trip is", () => {
    render(<ExpenseSpendCard summary={summary("0")} budgetHref={null} />);

    expect(screen.getByText(/4\.230\.000\s*₫ over/)).not.toBeNull();
  });

  it("offers a budget link to captains and stays quiet for members", () => {
    const { rerender } = render(<ExpenseSpendCard summary={summary(null)} budgetHref="/trips/t/edit" />);
    expect(screen.getByRole("link", { name: "Set a budget" })).toHaveAttribute("href", "/trips/t/edit");

    rerender(<ExpenseSpendCard summary={summary(null)} budgetHref={null} />);
    expect(screen.queryByRole("link", { name: "Set a budget" })).toBeNull();
    expect(screen.queryByText(/budget/)).toBeNull();
  });

  it("marks amounts unverified after a failed refresh", () => {
    render(<ExpenseSpendCard summary={summary(null)} budgetHref={null} freshness="stale" />);

    expect(screen.getByRole("status")).toHaveTextContent("These amounts may be out of date.");
  });
});

describe("ExpenseLedgerFooter", () => {
  it("shows the total and money still missing, with the captain's next step", () => {
    const onShowMissing = vi.fn();
    render(
      <ExpenseLedgerFooter
        summary={summary(null, "1010000", "60000")}
        step={{ kind: "collect" }}
        busy={false}
        onShowMissing={onShowMissing}
        onFinalize={vi.fn()}
      />,
    );

    expect(screen.getByText(/1\.010\.000\s*₫ still to collect/)).not.toBeNull();
    expect(screen.getByText(/60\.000\s*₫ collected extra/)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show unpaid" }));
    expect(onShowMissing).toHaveBeenCalledTimes(1);
  });

  it("offers finalizing once everything is paid in", () => {
    const onFinalize = vi.fn();
    render(
      <ExpenseLedgerFooter
        summary={summary(null, "0")}
        step={{ kind: "finalize" }}
        busy={false}
        onShowMissing={vi.fn()}
        onFinalize={onFinalize}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Finalize settlement" }));
    expect(onFinalize).toHaveBeenCalledTimes(1);
  });

  it("keeps surplus in view while offering to finalize", () => {
    render(
      <ExpenseLedgerFooter
        summary={summary(null, "0", "60000")}
        step={{ kind: "finalize" }}
        busy={false}
        onShowMissing={vi.fn()}
        onFinalize={vi.fn()}
      />,
    );

    expect(screen.getByText(/60\.000\s*₫ collected extra/)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Finalize settlement" })).not.toBeNull();
  });

  it("shows only the total when nothing is off", () => {
    render(
      <ExpenseLedgerFooter summary={summary(null, "0")} step={null} busy={false} onShowMissing={vi.fn()} onFinalize={vi.fn()} />,
    );

    expect(screen.getByText("Total")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
