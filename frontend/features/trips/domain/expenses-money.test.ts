import { describe, expect, it, vi } from "vitest";

import type { ExpenseDashboardResponse, SettlementTransfer } from "@/features/trips/domain/expenses-types";
import {
  compareTripBudget,
  expenseAmountHint,
  formatAmountSum,
  formatExpenseMoney,
  formatPaymentMoney,
  isReadyToFinalize,
  readBackExpenseAmount,
  getExpenseFundingPercent,
  getExpenseStatusLabel,
  getSettlementTransferRoleState,
  normalizeExpenseMoneyInput,
  summarizeExpenseDashboard,
} from "@/features/trips/domain/expenses-money";

const payer = {
  id: "member-payer",
  display_name: "Payer",
  identify_tag: null,
};

const recipient = {
  id: "member-recipient",
  display_name: "Recipient",
  identify_tag: null,
};

function makeTransfer(
  overrides: Partial<SettlementTransfer> = {},
): SettlementTransfer {
  return {
    id: "transfer-1",
    payer,
    recipient,
    amount: "125000",
    payer_marked_sent_at: null,
    recipient_confirmed_at: null,
    ...overrides,
  };
}

describe("expense money helpers", () => {
  it("formats VND and USD values without scientific notation", () => {
    expect(formatExpenseMoney("600000", "VND")).toMatch(/600/);
    expect(formatExpenseMoney("600000", "VND")).toMatch(/[₫đ]/i);
    expect(formatExpenseMoney("-300000", "VND")).not.toMatch(/e\+?/i);

    expect(formatExpenseMoney("10.5", "USD")).toBe("$10.50");
    expect(formatExpenseMoney(0, "USD")).toBe("$0.00");
    expect(formatExpenseMoney("90071992547409.93", "USD")).toBe("$90,071,992,547,409.93");
  });

  it("formats cross-trip payment amounts without repeating VND while keeping non-VND codes unambiguous", () => {
    const vnd = formatPaymentMoney("4230000.00", "VND");
    expect(vnd).toMatch(/4\.230\.000\s*₫/);
    expect(vnd).not.toMatch(/VND/i);
    expect(formatPaymentMoney("4230000", " vnd ")).toBe(vnd);
    expect(formatPaymentMoney("9007199254740993", "VND")).toMatch(/9\.007\.199\.254\.740\.993\s*₫/);

    const usd = formatPaymentMoney("100.00", "USD");
    expect(usd).toContain("USD");
    expect(usd).toContain("100.00");
    expect(usd).not.toContain("$");

    const sgd = formatPaymentMoney("100.00", "SGD");
    expect(sgd).toContain("SGD");
    expect(sgd).toContain("100.00");
    expect(sgd).not.toContain("$");

    expect(formatPaymentMoney("90071992547409.93", "USD")).toContain("90,071,992,547,409.93");
    expect(formatPaymentMoney("12500", "JPY")).toMatch(/JPY\s*12,500/);
    expect(formatPaymentMoney("100.00", "CHF")).toMatch(/^CHF\s*100\.00$/);
  });

  it("keeps separators, spacing, rounding and exact digits for repeated amounts", () => {
    const nbsp = "\u00a0";
    for (let pass = 0; pass < 2; pass += 1) {
      expect(formatExpenseMoney("1234567.00", "VND")).toBe(`1.234.567${nbsp}₫`);
      expect(formatExpenseMoney("-1234567.89", "EUR")).toBe(`-1.234.567,89${nbsp}€`);
      expect(formatExpenseMoney("-0.5", "USD")).toBe("-$0.50");
      expect(formatExpenseMoney("1.005", "USD")).toBe("$1.01");
      expect(formatExpenseMoney("invalid", "USD")).toBe("$0.00");
      expect(formatPaymentMoney("9007199254740993.01", "USD")).toBe(`USD${nbsp}9,007,199,254,740,993.01`);
      expect(formatExpenseMoney("9007199254740993.01", "CHF")).toBe(`CHF${nbsp}9,007,199,254,740,993.01`);
    }
  });

  it("reuses one formatter per trip currency and display, and keeps none for other codes", () => {
    const create = vi.spyOn(Intl, "NumberFormat");
    try {
      const created = (format: () => void) => {
        format();
        create.mockClear();
        format();
        return create.mock.calls.length;
      };
      expect(created(() => formatExpenseMoney("1", "THB"))).toBe(0);
      expect(created(() => formatPaymentMoney("1", "THB"))).toBe(0);
      expect(formatPaymentMoney("1", "THB")).not.toBe(formatExpenseMoney("1", "THB"));
      expect(created(() => formatExpenseMoney("1", "CHF"))).toBe(1);
      expect(formatExpenseMoney("1.5", "not a code")).toBe("1.5 NOT A CODE");
    } finally {
      create.mockRestore();
    }
  });

  it("normalizes zero-decimal currency money input with common grouping separators", () => {
    expect(normalizeExpenseMoneyInput("1.500.000", "VND")).toMatchObject({
      value: "1500000",
      error: null,
    });
    expect(normalizeExpenseMoneyInput("1,500,000", "VND")).toMatchObject({
      value: "1500000",
      error: null,
    });
    expect(normalizeExpenseMoneyInput("1500000", "VND")).toMatchObject({
      value: "1500000",
      error: null,
    });
    expect(normalizeExpenseMoneyInput("1500000.50", "VND")).toMatchObject({
      value: null,
      error: expect.any(String),
    });
  });

  it("normalizes decimal currency money input without stripping decimal separators", () => {
    expect(normalizeExpenseMoneyInput("1,500.50", "USD")).toMatchObject({
      value: "1500.50",
      error: null,
    });
    expect(normalizeExpenseMoneyInput("1500.50", "USD")).toMatchObject({
      value: "1500.50",
      error: null,
    });
    expect(normalizeExpenseMoneyInput("1.500,50", "USD")).toMatchObject({
      value: null,
      error: expect.any(String),
    });
  });

  it("calculates funding percent with clamping and invalid totals", () => {
    expect(getExpenseFundingPercent({ paid_amount: "25", total_amount: "100" })).toBe(25);
    expect(getExpenseFundingPercent({ paid_amount: "150", total_amount: "100" })).toBe(100);
    expect(getExpenseFundingPercent({ paid_amount: "-10", total_amount: "100" })).toBe(0);
    expect(getExpenseFundingPercent({ paid_amount: "25", total_amount: "0" })).toBe(0);
    expect(getExpenseFundingPercent({ paid_amount: "25", total_amount: "not-a-number" })).toBe(0);
  });

  it("returns English status labels", () => {
    expect(getExpenseStatusLabel("UNDERFUNDED")).toBe("Underfunded");
    expect(getExpenseStatusLabel("FUNDED")).toBe("Funded");
    expect(getExpenseStatusLabel("OVERFUNDED")).toBe("Overfunded");
  });

  it("formats zero-decimal currency balances without a decimal portion", () => {
    expect(formatExpenseMoney("-300000", "VND")).not.toMatch(/[.,]\d{2}\b/);
    expect(formatExpenseMoney("12500", "JPY")).not.toMatch(/[.,]\d{2}\b/);
    expect(formatExpenseMoney("12500", "JPY")).toMatch(/12[.,]?500/);
  });

  it("returns settlement role actions for payer and recipient only", () => {
    expect(getSettlementTransferRoleState(makeTransfer(), payer.id)).toMatchObject({
      isPayer: true,
      isRecipient: false,
      isSent: false,
      isReceived: false,
      canMarkSent: true,
      canConfirmReceived: false,
      actionLabel: "I sent it",
    });

    expect(getSettlementTransferRoleState(makeTransfer(), recipient.id)).toMatchObject({
      isPayer: false,
      isRecipient: true,
      canMarkSent: false,
      canConfirmReceived: false,
      actionLabel: null,
    });

    expect(
      getSettlementTransferRoleState(
        makeTransfer({ payer_marked_sent_at: "2026-05-01T09:00:00Z" }),
        recipient.id,
      ),
    ).toMatchObject({
      isPayer: false,
      isRecipient: true,
      isSent: true,
      canMarkSent: false,
      canConfirmReceived: true,
      actionLabel: "I received it",
    });

    expect(
      getSettlementTransferRoleState(
        makeTransfer({
          payer_marked_sent_at: "2026-05-01T09:00:00Z",
          recipient_confirmed_at: "2026-05-01T10:00:00Z",
        }),
        payer.id,
      ),
    ).toMatchObject({
      isSent: true,
      isReceived: true,
      canMarkSent: false,
      canConfirmReceived: false,
      actionLabel: null,
    });

    expect(getSettlementTransferRoleState(makeTransfer(), "captain")).toMatchObject({
      isPayer: false,
      isRecipient: false,
      canMarkSent: false,
      canConfirmReceived: false,
      actionLabel: null,
    });
  });
});

describe("viewer expense balance", () => {
  const dashboard: ExpenseDashboardResponse = {
    currency_code: "USD",
    budget_estimate: null,
    summary: {
      total_amount: "500.50",
      paid_amount: "500.50",
      missing_amount: "0.00",
      surplus_amount: "0.00",
    },
    permissions: { can_manage_expenses: true },
    my_balance: { balance: "-10.00" },
    member_balances: {
      [payer.id]: { balance: "-10.00" },
      [recipient.id]: { balance: "10.00" },
    },
    expenses: [],
    expense_count: 0,
    expense_counts: { all: 0, attention: 0, missing: 0, overfunded: 0 },
    next_cursor: null,
    settlement: null,
  };

  function finalized(transfers: SettlementTransfer[]): ExpenseDashboardResponse {
    return {
      ...dashboard,
      settlement: { id: "settlement", status: "FINALIZED", finalized_at: "2026-05-01", transfers },
    };
  }

  it("shows the noncollector's estimate in the trip currency", () => {
    const response = { ...dashboard, my_balance: { balance: "10.00" } };
    expect(summarizeExpenseDashboard(response, recipient.id)).toMatchObject({
      currencyCode: "USD",
      formattedTotal: "$500.50",
      fundingPercent: 100,
      balance: { net: "You would receive $10.00", held: "$0.00", personal: "+$10.00" },
    });
  });

  it("uses the viewer row even when the collector's excess exactly offsets the surplus", () => {
    const response = {
      ...dashboard,
      my_balance: { balance: "0.01", surplus_held: "0.01" },
      member_balances: { [payer.id]: { balance: "0.00" } },
    };
    expect(summarizeExpenseDashboard(response, payer.id).balance).toMatchObject({
      net: "No transfer expected", personal: "+$0.01", held: "$0.01",
    });
  });

  it("never falls back to the personal difference without a viewer row", () => {
    expect(summarizeExpenseDashboard(dashboard, null).balance).toBeNull();
    expect(summarizeExpenseDashboard(dashboard, "new-member").balance).toBeNull();
  });

  it("keeps incomplete collection provisional even with a surplus on another expense", () => {
    const response = {
      ...dashboard,
      summary: { ...dashboard.summary, missing_amount: "0.01", surplus_amount: "0.01" },
    };
    expect(summarizeExpenseDashboard(response, payer.id).balance).toMatchObject({
      netLabel: "Net so far", net: "-$10.00", progress: ["Collection incomplete"],
    });
  });

  it("separates unsent, pending and confirmed amounts for the viewer only", () => {
    const sent = "2026-05-01T09:00:00Z";
    const response = finalized([
      makeTransfer({ amount: "0.10" }),
      makeTransfer({ amount: "0.20", recipient: { ...recipient, id: "second" } }),
      makeTransfer({ amount: "2.03", payer_marked_sent_at: sent }),
      makeTransfer({ amount: "7.67", payer_marked_sent_at: sent, recipient_confirmed_at: sent }),
      makeTransfer({ amount: "42.00", payer: { ...payer, id: "other" } }),
    ]);
    expect(summarizeExpenseDashboard(response, payer.id).balance).toMatchObject({
      netLabel: "Net at settlement",
      net: "-$10.00",
      progress: ["To send $0.30", "Awaiting confirmation $2.03", "Paid $7.67"],
    });
  });

  it("describes confirmed transfers as history for both sides", () => {
    const transfer = makeTransfer({ amount: "10.00", payer_marked_sent_at: "2026-05-01" });
    const response = finalized([{ ...transfer, recipient_confirmed_at: "2026-05-02" }]);
    expect(summarizeExpenseDashboard(response, payer.id).balance?.progress).toEqual(["Paid $10.00"]);
    const my_balance = { balance: "10.00" };
    expect(summarizeExpenseDashboard({ ...response, my_balance }, recipient.id).balance).toEqual({
      personal: "+$10.00",
      held: "$0.00",
      netLabel: "Net at settlement",
      net: "+$10.00",
      progress: ["Received $10.00"],
    });
    const pending = { ...finalized([transfer]), my_balance };
    expect(summarizeExpenseDashboard(pending, recipient.id).balance?.progress)
      .toEqual(["Awaiting your confirmation $10.00"]);
  });
});

describe("Phase 4 expense overview helpers", () => {
  const dashboard = (overrides: Partial<ExpenseDashboardResponse> = {}): ExpenseDashboardResponse => withCounts({
    currency_code: "VND",
    budget_estimate: "12000000",
    summary: { total_amount: "4230000", paid_amount: "4230000", missing_amount: "0", surplus_amount: "0" },
    permissions: { can_manage_expenses: true },
    my_balance: { balance: "0" },
    member_balances: {},
    expenses: [{
      id: "e1", split_mode: "EQUAL", updated_at: "", title: "Hotel", description: "", currency_code: "VND",
      status: "FUNDED", collector: payer, locked: false,
      total_amount: "4230000", paid_amount: "4230000", missing_amount: "0", surplus_amount: "0",
    }],
    settlement: null,
    ...overrides,
  }, overrides);
  const withCounts = (
    base: Omit<ExpenseDashboardResponse, "expense_count" | "expense_counts" | "next_cursor">,
    overrides: Partial<ExpenseDashboardResponse>,
  ): ExpenseDashboardResponse => ({
    ...base,
    expense_count: overrides.expense_count ?? base.expenses.length,
    expense_counts: overrides.expense_counts ?? {
      all: base.expenses.length,
      attention: base.expenses.filter(({ status }) => status !== "FUNDED").length,
      missing: base.expenses.filter(({ status }) => status === "UNDERFUNDED").length,
      overfunded: base.expenses.filter(({ status }) => status === "OVERFUNDED").length,
    },
    next_cursor: overrides.next_cursor ?? null,
  });

  it("shows the remaining budget from 12.000.000 after 4.230.000 is spent", () => {
    const budget = compareTripBudget(dashboard(), 3).budget;
    expect(budget?.status).toBe("Remaining");
    expect(budget?.difference).toBe(formatExpenseMoney("7770000", "VND"));
  });

  it("keeps an unset budget distinct from a zero budget", () => {
    expect(compareTripBudget(dashboard({ budget_estimate: null }), 3).budget).toBeNull();
    const zero = compareTripBudget(dashboard({ budget_estimate: "0" }), 3).budget;
    expect(zero?.total).toBe(formatExpenseMoney("0", "VND"));
    expect(zero?.status).toBe("Over budget");
  });

  it("is ready to finalize only with expenses and nothing missing", () => {
    expect(isReadyToFinalize(dashboard())).toBe(true);
    expect(isReadyToFinalize(dashboard({ expenses: [] }))).toBe(false);
    expect(isReadyToFinalize(dashboard({
      summary: { total_amount: "4230000", paid_amount: "3220000", missing_amount: "1010000.00", surplus_amount: "0" },
    }))).toBe(false);
  });

  it("sums pending amounts exactly in minor units", () => {
    expect(formatAmountSum(["0.10", "0.20"], "USD")).toBe(formatExpenseMoney("0.30", "USD"));
    expect(formatAmountSum(["450000", "120000.00"], "VND")).toBe(formatExpenseMoney("570000", "VND"));
  });

  it("reads back a valid amount in the trip format and explains invalid ones", () => {
    expect(readBackExpenseAmount("4230000", "VND")).toBe(formatExpenseMoney("4230000", "VND"));
    expect(readBackExpenseAmount("4.230.000", "VND")).toBe(formatExpenseMoney("4230000", "VND"));
    expect(readBackExpenseAmount("4.23", "VND")).toBeNull();
    expect(readBackExpenseAmount("0", "USD")).toBeNull();
    expect(expenseAmountHint("VND")).toMatch(/whole amount in VND/);
    expect(expenseAmountHint("USD")).toMatch(/two decimals/);
  });
});
