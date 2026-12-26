import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { formatExpenseMoney } from "@/features/trips/domain/expenses-money";
import { buildExpenseListItem } from "@/features/trips/presentation/expenses-test-helpers";
import { ExpenseListRow } from "@/features/trips/presentation/expense-list-row";

describe("ExpenseListRow", () => {
  it("shows the title, collector, amount and one status, and emits selection", () => {
    const onSelect = vi.fn();

    render(
      <ExpenseListRow
        expense={buildExpenseListItem({
          id: "expense-over",
          title: "Tiền bia",
          description: "Late night drinks",
          status: "OVERFUNDED",
          total_amount: "1000000",
          paid_amount: "1100000",
          missing_amount: "0",
          surplus_amount: "100000",
          collector: { id: "user-minh", display_name: "Minh Duong", identify_tag: "#MINH" },
        })}
        selected={true}
        onSelect={onSelect}
      />,
    );

    const row = screen.getByRole("button", { name: "Open Tiền bia" });
    expect(row.getAttribute("aria-pressed")).toBe("true");
    expect(row.textContent).toContain("Tiền bia");
    expect(row.textContent).toContain("Minh Duong");
    expect(normalize(row.textContent)).toContain(normalize(formatExpenseMoney("1000000", "VND")));
    expect(normalize(row.textContent)).toContain(`Surplus ${normalize(formatExpenseMoney("100000", "VND"))}`);
    expect(row.textContent).not.toContain("Late night drinks");
    expect(row.textContent).not.toContain("#MINH");

    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("expense-over");
  });

  it("shows a status only when an expense is off", () => {
    const { rerender } = render(
      <ExpenseListRow expense={buildExpenseListItem({ status: "FUNDED" })} selected={false} onSelect={vi.fn()} />,
    );
    expect(screen.getByRole("button").textContent).not.toMatch(/Missing|Surplus|Paid/);

    rerender(
      <ExpenseListRow
        expense={buildExpenseListItem({ status: "UNDERFUNDED", missing_amount: "70000" })}
        selected={false}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("button").textContent).toMatch(/Missing 70\.000\s*₫/);
  });

  it("names the viewer's own collections as You", () => {
    render(
      <ExpenseListRow
        expense={buildExpenseListItem({ collector: { id: "me", display_name: "Minh", identify_tag: null } })}
        currentUserId="me"
        selected={false}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("button").textContent).toContain("You");
    expect(screen.getByRole("button").textContent).not.toContain("Minh");
  });
});

function normalize(value: string | null): string {
  return (value ?? "").replace(/\s/g, " ");
}
