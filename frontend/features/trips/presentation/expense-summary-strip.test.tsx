import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ExpenseSummaryStrip } from "./expense-summary-strip";
import { buildExpenseDashboardResponse, buildExpenseSummary } from "./expenses-test-helpers";

function renderStrip(budget: string | null, options: { href?: string | null; freshness?: "current" | "updating" | "stale" } = {}) {
  const dashboard = buildExpenseDashboardResponse({
    budget_estimate: budget,
    summary: buildExpenseSummary({ total_amount: "4230000", paid_amount: "3220000", missing_amount: "1010000" }),
  });
  return render(
    <ExpenseSummaryStrip
      dashboard={dashboard}
      currentUserId={null}
      memberCount={3}
      budgetHref={options.href ?? null}
      freshness={options.freshness}
    />,
  );
}

describe("ExpenseSummaryStrip", () => {
  it("compares spending with the budget so the remainder is visible at once", () => {
    renderStrip("12000000");
    expect(screen.getByText("Total spending")).not.toBeNull();
    expect(screen.getByText(/^4\.230\.000\s*₫$/)).not.toBeNull();
    expect(screen.getByText("Remaining")).not.toBeNull();
    expect(screen.getByText(/^7\.770\.000\s*₫$/)).not.toBeNull();
    expect(screen.getByRole("meter", { name: "Budget used" })).toHaveAttribute("aria-valuenow", "35.25");
  });

  it("distinguishes an unset budget from a zero budget", () => {
    const { unmount } = renderStrip(null, { href: "/trips/t/edit" });
    expect(screen.getByText("No budget set")).not.toBeNull();
    expect(screen.getByRole("link", { name: "Set a budget" })).toHaveAttribute("href", "/trips/t/edit");
    unmount();

    renderStrip("0");
    expect(screen.queryByText("No budget set")).toBeNull();
    expect(screen.getByText("Budget")).not.toBeNull();
    expect(screen.getByText("Over budget")).not.toBeNull();
  });

  it("keeps personal amounts apart from group totals", () => {
    renderStrip("12000000");
    expect(screen.getByRole("heading", { name: "Your balance" })).not.toBeNull();
    expect(screen.getByText("Only your own money. These amounts are not group totals.")).not.toBeNull();
  });

  it("marks amounts unverified after a failed refresh", () => {
    renderStrip("12000000", { freshness: "stale" });
    expect(screen.getByRole("status")).toHaveTextContent("Showing the last loaded amounts.");
  });
});
