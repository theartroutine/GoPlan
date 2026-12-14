import type {
  ExpenseDashboardResponse,
  ExpenseDetailResponse,
  ExpenseListItem,
  ExpensePerson,
  SettlementTransfer,
} from "@/features/trips/domain/expenses-types";
import {
  compareTripBudget,
  formatAmountSum,
  formatExpenseMoney,
  getSettlementReadiness,
  getSettlementTransferRoleState,
} from "@/features/trips/domain/expenses-money";
import { isZeroDecimalTripCurrency } from "@/features/trips/domain/money";

const isNonZero = (amount: string | undefined | null) => !!amount && /[1-9]/.test(amount);

/** What the group spent against its budget, plus money still off. */
export type SpendSummary = {
  spent: string;
  budget: null | { total: string; over: boolean; difference: string; percent: number | null };
  missing: string | null;
  surplus: string | null;
};

export function getSpendSummary(dashboard: ExpenseDashboardResponse, memberCount: number): SpendSummary {
  const currency = dashboard.currency_code;
  const { budget } = compareTripBudget(dashboard, memberCount);
  return {
    spent: formatExpenseMoney(dashboard.summary.total_amount, currency),
    budget: budget && {
      total: budget.total,
      over: budget.status === "Over budget",
      difference: budget.difference,
      percent: budget.percent,
    },
    missing: isNonZero(dashboard.summary.missing_amount)
      ? formatExpenseMoney(dashboard.summary.missing_amount, currency)
      : null,
    surplus: isNonZero(dashboard.summary.surplus_amount)
      ? formatExpenseMoney(dashboard.summary.surplus_amount, currency)
      : null,
  };
}

/** The captain's next settlement step, shown at the foot of the ledger. */
export type SettleStep = { kind: "collect" } | { kind: "finalize" };

export function getSettleStep(dashboard: ExpenseDashboardResponse, canSettle: boolean): SettleStep | null {
  if (!canSettle || dashboard.settlement?.status === "FINALIZED" || dashboard.expenses.length === 0) return null;
  if (getSettlementReadiness(dashboard).canFinalize) return { kind: "finalize" };
  return { kind: "collect" };
}

export type TransferStatus = "Received" | "Sent" | "Not sent";

export type TransferLine = {
  transfer: SettlementTransfer;
  amount: string;
  status: TransferStatus;
  /** The other person, or null when the viewer is not part of this transfer. */
  counterparty: ExpensePerson | null;
  action: "sent" | "received" | null;
};

export type MoneySegment = { key: "done" | "sent" | "open"; label: string; amount: string; weight: number };

/** The viewer's own position: one headline figure and the transfers that settle it. */
export type ViewerMoney = {
  label: string;
  value: string;
  tone: "in" | "out" | "even";
  segments: MoneySegment[];
  mine: TransferLine[];
  others: TransferLine[];
};

export function getViewerMoney(dashboard: ExpenseDashboardResponse, currentUserId: string | null): ViewerMoney {
  const currency = dashboard.currency_code;
  const settlement = dashboard.settlement?.status === "FINALIZED" ? dashboard.settlement : null;
  const net = currentUserId && dashboard.expenses.length ? dashboard.member_balances[currentUserId]?.balance : undefined;
  const lines = (settlement?.transfers ?? []).map((transfer) => toLine(transfer, currentUserId, currency));
  const mine = lines.filter((line) => line.counterparty)
    .sort((a, b) => Number(!!b.action) - Number(!!a.action));
  const others = lines.filter((line) => !line.counterparty);
  const base = { mine, others, segments: [] as MoneySegment[] };

  if (net == null || !isNonZero(net)) {
    return { ...base, label: "Your balance", value: settlement ? "Settled up" : "Even", tone: "even" };
  }

  const paying = net.startsWith("-");
  const tone = paying ? "out" : "in";
  if (!settlement) {
    return {
      ...base,
      label: paying ? "You'd pay" : "You'd get back",
      value: formatExpenseMoney(net.replace(/^-/, ""), currency),
      tone,
    };
  }

  const sum = (list: TransferLine[]) => formatAmountSum(list.map((line) => line.transfer.amount), currency);
  const done = mine.filter((line) => line.status === "Received");
  const sent = mine.filter((line) => line.status === "Sent");
  const open = mine.filter((line) => line.status === "Not sent");
  const segments = mine.length ? ([
    { key: "done", label: paying ? "paid" : "received", list: done },
    { key: "sent", label: paying ? "awaiting confirmation" : "to confirm", list: sent },
    { key: "open", label: paying ? "to send" : "not sent", list: open },
  ] as const).filter(({ list }) => list.length).map(({ key, label, list }) => ({
    key, label, amount: sum(list), weight: minorUnits(list, currency),
  })) : [];

  const headline = paying
    ? open.length ? { label: "You pay", value: sum(open) }
      : sent.length ? { label: "Awaiting confirmation", value: sum(sent) }
        : { label: "Your balance", value: "Settled up" }
    : open.length + sent.length ? { label: "You get back", value: sum([...sent, ...open]) }
      : { label: "Your balance", value: "Settled up" };

  return { ...base, ...headline, segments, tone: headline.value === "Settled up" ? "even" : tone };
}

function toLine(transfer: SettlementTransfer, currentUserId: string | null, currency: string): TransferLine {
  const role = currentUserId ? getSettlementTransferRoleState(transfer, currentUserId) : null;
  return {
    transfer,
    amount: formatExpenseMoney(transfer.amount, currency),
    status: transfer.recipient_confirmed_at ? "Received" : transfer.payer_marked_sent_at ? "Sent" : "Not sent",
    counterparty: role?.isPayer ? transfer.recipient : role?.isRecipient ? transfer.payer : null,
    action: role?.canMarkSent ? "sent" : role?.canConfirmReceived ? "received" : null,
  };
}

/** A bar weight only; amounts shown to people come from the exact formatter. */
function minorUnits(list: TransferLine[], currency: string): number {
  const whole = isZeroDecimalTripCurrency(currency);
  return list.reduce((total, { transfer }) => total + Number(transfer.amount) * (whole ? 1 : 100), 0);
}

/** A problem worth showing on a ledger row; paid expenses need no status. */
export function getExpenseRowProblem(expense: ExpenseListItem): string | null {
  if (expense.status === "UNDERFUNDED") {
    return `Missing ${formatExpenseMoney(expense.missing_amount, expense.currency_code)}`;
  }
  if (expense.status === "OVERFUNDED") {
    return `Surplus ${formatExpenseMoney(expense.surplus_amount, expense.currency_code)}`;
  }
  return null;
}

/**
 * Why people show a negative difference on an exactly paid expense: someone covered for them,
 * and settling up pays that back. Missing money and surplus are shown elsewhere; with a surplus
 * a positive difference can be extra collected rather than cover, so neither gets this note.
 */
export function getExpenseCoverNote(detail: ExpenseDetailResponse, finalized: boolean): string | null {
  if (detail.status !== "FUNDED") return null;
  const covering = detail.participants.filter(({ balance }) => isNonZero(balance) && !balance.startsWith("-"));
  if (covering.length === 0) return null;
  const payback = finalized ? "The settlement transfers pay it back." : "Settling up pays it back.";
  const [first, ...rest] = covering;
  if (rest.length === 0) {
    return `${first.display_name} covered ${formatExpenseMoney(first.balance, detail.currency_code)} for the others. ${payback}`;
  }
  return `${first.display_name} and ${rest.length === 1 ? "1 other" : `${rest.length} others`} covered extra for the others. ${payback}`;
}
