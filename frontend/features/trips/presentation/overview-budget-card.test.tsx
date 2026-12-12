import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { buildExpenseDashboardResponse, buildExpenseSummary } from "./expenses-test-helpers";
import { OverviewBudgetCard } from "./overview-budget-card";
import { useExpensesData } from "./trip-tab-data";

vi.mock("./trip-tab-data", () => ({ useExpensesData: vi.fn() }));
const syncBudget = vi.fn();
vi.mock("./trip-context", () => ({ useTripContext: () => ({ syncBudget }) }));

const card = <OverviewBudgetCard canEdit tripId="trip-1" memberCount={4} />;
const read = vi.mocked(useExpensesData);

function ready(budget: string | null, total: string, currency = "USD") {
  return {
    data: buildExpenseDashboardResponse({
      budget_estimate: budget, currency_code: currency,
      summary: buildExpenseSummary({ total_amount: total, paid_amount: "99.00", surplus_amount: "45.00" }),
      permissions: { can_manage_expenses: true },
    }),
    loading: false, preview: false, error: null, reload: vi.fn(), externalRevision: 0,
  };
}

describe("OverviewBudgetCard", () => {
  it("keeps spending visible without a budget and allows only a current captain to set one", () => {
    const result = ready(null, "10.01");
    read.mockReturnValue(result);
    const view = render(card);
    expect(screen.getByText(/Not set yet/)).toBeVisible();
    expect(screen.getByText("$10.01")).toBeVisible();
    expect(screen.queryByText(/Remaining|Over budget|At budget/)).toBeNull();
    expect(screen.getByRole("link", { name: "Set a budget" })).toHaveAttribute("href", "/trips/trip-1/edit");
    result.data.permissions.can_manage_expenses = false;
    view.rerender(<OverviewBudgetCard canEdit tripId="trip-1" memberCount={4} />);
    expect(screen.queryByRole("link", { name: "Set a budget" })).toBeNull();
  });

  it("preserves the VND per-person estimate and does not count payments as spending", () => {
    read.mockReturnValue(ready("4000000", "300001", "VND"));
    render(card);
    expect(screen.getByText(/4\.000\.000/)).toBeVisible();
    expect(screen.getByText(/1\.000\.000.*per person/)).toBeVisible();
    expect(screen.getByText(/3\.699\.999/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Edit budget" })).toHaveAttribute("href", "/trips/trip-1/edit");
  });

  it.each([
    ["10.10", "10.09", "Remaining", "$0.01"],
    ["10.10", "10.10", "At budget", "$0.00"],
    ["10.10", "10.11", "Over budget", "$0.01"],
    ["0.00", "0.01", "Over budget", "$0.01"],
    ["0.00", "0.00", "At budget", "$0.00"],
    ["999999999999.99", "90071992547409.93", "Over budget", "$89,071,992,547,409.94"],
  ])("compares %s with %s exactly", (estimate, spent, label, amount) => {
    read.mockReturnValue(ready(estimate, spent));
    render(<OverviewBudgetCard canEdit={false} tripId="trip-1" memberCount={0} />);
    expect(screen.getByText(/Add members to split/)).toBeVisible();
    expect(screen.getByText(label).parentElement).toHaveTextContent(amount);
    expect(screen.queryByText(/Not set yet|Edit budget/)).toBeNull();
    expect(Boolean(screen.queryByText("No expenses yet."))).toBe(spent === "0.00");
  });

  it("never shows preview or failed amounts, and retries in place", () => {
    syncBudget.mockClear();
    const result = ready("20.00", "9.99");
    read.mockReturnValue({ ...result, preview: true, loading: true });
    const view = render(card);
    expect(screen.getByText(/Checking spending/)).toBeVisible();
    expect(screen.queryByText("$9.99")).toBeNull();
    read.mockReturnValue({ ...result, error: "Failed" });
    view.rerender(<OverviewBudgetCard canEdit tripId="trip-1" memberCount={4} />);
    expect(screen.queryByText("$9.99")).toBeNull();
    expect(screen.queryByText("Edit budget")).toBeNull();
    expect(syncBudget).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Review expenses" })).toHaveAttribute("href", "/trips/trip-1/expenses");
    fireEvent.click(screen.getByRole("button", { name: "Retry spending" }));
    expect(result.reload).toHaveBeenCalledOnce();
  });
});
