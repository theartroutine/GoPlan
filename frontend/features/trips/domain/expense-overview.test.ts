import { describe, expect, it } from "vitest";

import { getExpenseCoverNote, getSettleStep, getViewerMoney } from "@/features/trips/domain/expense-overview";
import {
  buildExpenseDashboardResponse,
  buildExpenseDetailResponse,
  buildExpenseParticipantContribution,
  buildExpenseSummary,
  buildSettlementTransfer,
  buildTripSettlement,
} from "@/features/trips/presentation/expenses-test-helpers";

const me = { id: "me", display_name: "Me", identify_tag: null };
const paid = buildExpenseSummary({ paid_amount: "1200000.00", missing_amount: "0.00" });

describe("getSettleStep", () => {
  it("asks the captain to collect missing money, then to finalize", () => {
    expect(getSettleStep(buildExpenseDashboardResponse(), true)).toEqual({ kind: "collect" });
    expect(getSettleStep(buildExpenseDashboardResponse({ summary: paid }), true)).toEqual({ kind: "finalize" });
  });

  it("has nothing for members, empty trips or a finalized settlement", () => {
    expect(getSettleStep(buildExpenseDashboardResponse(), false)).toBeNull();
    expect(getSettleStep(buildExpenseDashboardResponse({ expenses: [] }), true)).toBeNull();
    expect(getSettleStep(buildExpenseDashboardResponse({ settlement: buildTripSettlement() }), true)).toBeNull();
  });
});

describe("getViewerMoney", () => {
  it("estimates the viewer's position before settling", () => {
    const money = getViewerMoney(
      buildExpenseDashboardResponse({ member_balances: { me: { balance: "-60333" } } }),
      "me",
    );

    expect(money).toMatchObject({ label: "You'd pay", tone: "out", segments: [], mine: [] });
    expect(money.value).toMatch(/^60\.333\s*₫$/);
  });

  it("shows what is still open after a partial payment", () => {
    const transfers = [
      buildSettlementTransfer({
        id: "a",
        payer: me,
        amount: "7.00",
        payer_marked_sent_at: "2026-05-01T12:30:00Z",
        recipient_confirmed_at: "2026-05-01T12:35:00Z",
      }),
      buildSettlementTransfer({ id: "b", payer: me, amount: "3.00" }),
    ];
    const dashboard = (list = transfers) => buildExpenseDashboardResponse({
      currency_code: "USD",
      summary: paid,
      member_balances: { me: { balance: "-10.00" } },
      settlement: buildTripSettlement({ transfers: list }),
    });

    const open = getViewerMoney(dashboard(), "me");
    expect(open).toMatchObject({ label: "You pay", value: "$3.00" });
    expect(open.segments.map(({ key, amount }) => [key, amount])).toEqual([["done", "$7.00"], ["open", "$3.00"]]);
    expect(open.mine.map((line) => [line.transfer.id, line.action])).toEqual([["b", "sent"], ["a", null]]);

    const waiting = getViewerMoney(
      dashboard([transfers[0], { ...transfers[1], payer_marked_sent_at: "2026-05-01T12:40:00Z" }]),
      "me",
    );
    expect(waiting).toMatchObject({ label: "Awaiting confirmation", value: "$3.00" });

    const done = getViewerMoney(
      dashboard(transfers.map((transfer) => ({
        ...transfer,
        payer_marked_sent_at: "2026-05-01T12:40:00Z",
        recipient_confirmed_at: "2026-05-01T13:00:00Z",
      }))),
      "me",
    );
    expect(done).toMatchObject({ value: "Settled up", tone: "even" });
  });

  it("separates the viewer's transfers from everyone else's", () => {
    const money = getViewerMoney(buildExpenseDashboardResponse({
      summary: paid,
      member_balances: { me: { balance: "300000" } },
      settlement: buildTripSettlement({
        transfers: [
          buildSettlementTransfer({ id: "in", recipient: me, payer_marked_sent_at: "2026-05-01T12:30:00Z" }),
          buildSettlementTransfer({ id: "other" }),
        ],
      }),
    }), "me");

    expect(money.label).toBe("You get back");
    expect(money.mine).toHaveLength(1);
    expect(money.mine[0]).toMatchObject({ status: "Sent", action: "received", counterparty: { id: "user-payer" } });
    expect(money.others.map((line) => line.transfer.id)).toEqual(["other"]);
    expect(money.others[0].action).toBeNull();
  });
});

describe("getExpenseCoverNote", () => {
  const covered = (status: "FUNDED" | "UNDERFUNDED" | "OVERFUNDED") => buildExpenseDetailResponse({
    status,
    participants: [
      buildExpenseParticipantContribution({ display_name: "Chi", contributed_amount: "1200000.00", balance: "900000.00" }),
      buildExpenseParticipantContribution({ user_id: "an", display_name: "An", contributed_amount: "0.00", balance: "-300000.00" }),
    ],
  });

  it("explains who covered for the others and how it is paid back", () => {
    expect(getExpenseCoverNote(covered("FUNDED"), false)).toMatch(
      /^Chi covered 900\.000\s*₫ for the others\. Settling up pays it back\.$/,
    );
    expect(getExpenseCoverNote(covered("FUNDED"), true)).toMatch(/The settlement transfers pay it back\.$/);
  });

  it("stays quiet while money is missing, extra was collected, or nobody paid extra", () => {
    expect(getExpenseCoverNote(covered("UNDERFUNDED"), false)).toBeNull();
    // Two people both overpaying their shares is surplus, not one covering the other.
    expect(getExpenseCoverNote(covered("OVERFUNDED"), false)).toBeNull();
    expect(getExpenseCoverNote(buildExpenseDetailResponse({
      status: "FUNDED",
      participants: [buildExpenseParticipantContribution({ balance: "0.00" })],
    }), false)).toBeNull();
  });
});
