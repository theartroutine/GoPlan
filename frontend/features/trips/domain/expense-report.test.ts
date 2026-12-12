import { describe, expect, it } from "vitest";

import { expenseReportCsv, sharePercent } from "./expense-report";
import type { ExpenseReport } from "./expenses-types";
import { buildExpenseListItem, buildExpenseSummary, buildSettlementTransfer, buildTripSettlement } from "../presentation/expenses-test-helpers";

const report: ExpenseReport = {
  currency_code: "USD",
  summary: buildExpenseSummary({ total_amount: "10.01" }),
  expenses: [buildExpenseListItem({
    title: 'Đà Nẵng, "Lunch"\nBus', split_mode: "PERCENTAGE", currency_code: "USD",
    total_amount: "10.01", paid_amount: "11.51", missing_amount: "0.00", surplus_amount: "1.50",
  })],
  people: [{
    user_id: "member", display_name: "José", identify_tag: "@jose", former: true,
    share_amount: "7.51", contributed_amount: "0.00", surplus_held: "0.00", net_amount: "-7.51",
  }],
  settlement: buildTripSettlement({ transfers: [buildSettlementTransfer({ amount: "7.51" })] }),
};

describe("expense report", () => {
  it("keeps numeric balances, quotes Unicode and multiline text and separates costs from transfers", () => {
    const csv = expenseReportCsv(report);
    expect(csv).toMatch(/^\uFEFFRecord,Currency,Expense,Split,Collector,Cost/);
    const [header, expense, person, transfer, end] = csv.split("\r\n");
    expect(expense).toContain('"Expense","USD","Đà Nẵng, ""Lunch""\nBus","Percentage split"');
    expect(expense).toContain('"10.01","11.51","0.00","1.50"');
    expect(person).toContain('"José","\'@jose","Former","7.51","0.00","0.00",-7.51');
    expect(transfer).toContain('"7.51","Not sent"');
    expect(transfer.split(",")[header.split(",").indexOf("Cost")]).toBe("");
    expect(end).toBe("");
    expect(csv).not.toContain("Seafood dinner");
  });

  it.each(["=1+1", "+SUM(1,2)", "-1", "@SUM(A1)", "  =1", "\t=1", "\rhello", "\nhello", "\uFEFF＝1", "＠a", "\u200B+1"])(
    "escapes formula-like names and titles including %j",
    (name) => {
      const csv = expenseReportCsv({
        ...report,
        expenses: [buildExpenseListItem({ title: name })],
        people: [{ ...report.people[0], display_name: name }],
      });
      expect(csv.split(`"'${name}"`)).toHaveLength(3);
    },
  );

  it("keeps each approved cost in exactly one row across a large VND export", () => {
    const expenses = Array.from({ length: 250 }, (_, index) => buildExpenseListItem({
      id: String(index), title: "Vé", currency_code: "VND", total_amount: "11001",
      paid_amount: "0", missing_amount: "11001", surplus_amount: "0",
    }));
    const csv = expenseReportCsv({
      currency_code: "VND", expenses, people: [], settlement: null,
      summary: { total_amount: "2750250", paid_amount: "0", missing_amount: "2750250", surplus_amount: "0" },
    });
    const rows = csv.split("\r\n").slice(1, -1);
    expect(rows).toHaveLength(250);
    expect(rows.every((row) => row.startsWith('"Expense","VND"'))).toBe(true);
    expect(rows.reduce((sum, row) => sum + BigInt(row.split(",")[5].replaceAll('"', "")), BigInt(0)))
      .toBe(BigInt(2750250));
  });

  it("rounds only the displayed percentage even at a large scale", () => {
    expect(sharePercent("0", "0")).toBe(0);
    expect(sharePercent("1", "3")).toBe(33.3);
    expect(sharePercent("45035996273704.97", "90071992547409.94")).toBe(50);
    expect(sharePercent("7.51", "10.01")).toBe(75);
  });
});
