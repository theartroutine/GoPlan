import type {
  ExpenseDashboardResponse,
  ExpenseMoneySummary,
  ExpenseStatus,
  SettlementTransfer,
} from "@/features/trips/domain/expenses-types";
import {
  DEFAULT_TRIP_CURRENCY,
  getTripCurrencyOption,
  isVndCurrency,
  isZeroDecimalTripCurrency,
  normalizeCurrencyCode,
} from "@/features/trips/domain/money";

type ExpenseFundingAmounts = Pick<ExpenseMoneySummary, "paid_amount" | "total_amount">;

export type NormalizedExpenseMoneyInput = {
  value: string | null;
  error: string | null;
};

export type ExpenseStatusTone = "warning" | "success" | "danger";

type ViewerBalance = {
  personal: string;
  held: string;
  netLabel: string;
  net: string;
  progress: string[];
};

export type ExpenseDashboardMoneySummary = {
  currencyCode: string;
  formattedTotal: string;
  formattedPaid: string;
  formattedMissing: string;
  formattedSurplus: string;
  fundingPercent: number;
  balance: ViewerBalance | null;
};

function isDecimalAmount(value: string | number): value is `${number}` {
  return typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value);
}

// Trip currencies only, so codes from the server cannot grow this.
const tripCurrencyFormats = new Map<string, Intl.NumberFormat>();

function getCurrencyFormat(currencyCode: string, currencyDisplay: "symbol" | "code"): Intl.NumberFormat {
  const key = `${currencyCode} ${currencyDisplay}`;
  const existing = tripCurrencyFormats.get(key);
  if (existing) return existing;

  const formatOption = getTripCurrencyOption(currencyCode);
  const maximumFractionDigits = formatOption?.maximumFractionDigits ?? 2;
  const format = new Intl.NumberFormat(formatOption?.locale ?? "en-US", {
    style: "currency",
    currency: currencyCode,
    currencyDisplay,
    minimumFractionDigits: maximumFractionDigits,
    maximumFractionDigits,
  });
  if (formatOption) tripCurrencyFormats.set(key, format);
  return format;
}

function formatCurrencyAmount(
  amount: string | number,
  currencyCode: string,
  currencyDisplay: "symbol" | "code",
): string {
  const numericAmount = isDecimalAmount(amount) ? amount : parseMoneyAmount(amount);
  const normalizedCurrencyCode = normalizeCurrencyCode(currencyCode) || DEFAULT_TRIP_CURRENCY;

  try {
    return getCurrencyFormat(normalizedCurrencyCode, currencyDisplay).format(numericAmount);
  } catch {
    return `${new Intl.NumberFormat("en-US", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(numericAmount)} ${normalizedCurrencyCode}`;
  }
}

export function formatExpenseMoney(
  amount: string | number,
  currencyCode: string,
): string {
  return formatCurrencyAmount(amount, currencyCode, "symbol");
}

/**
 * Format an amount for cross-trip payment lists and confirmations.
 * VND keeps one local currency indicator (`4.230.000 ₫`); other currencies
 * display their ISO code so USD, SGD, AUD and CAD stay unambiguous.
 */
export function formatPaymentMoney(
  amount: string | number,
  currencyCode: string,
): string {
  const normalizedCurrencyCode = normalizeCurrencyCode(currencyCode) || DEFAULT_TRIP_CURRENCY;
  return formatCurrencyAmount(
    amount,
    normalizedCurrencyCode,
    isVndCurrency(normalizedCurrencyCode) ? "symbol" : "code",
  );
}

export function normalizeExpenseMoneyInput(
  value: string,
  currencyCode: string,
): NormalizedExpenseMoneyInput {
  const trimmedValue = value.trim();
  const normalizedCurrencyCode = normalizeCurrencyCode(currencyCode) || DEFAULT_TRIP_CURRENCY;

  if (!trimmedValue) return { value: null, error: "Amount is required." };

  if (isZeroDecimalTripCurrency(normalizedCurrencyCode)) {
    return normalizeZeroDecimalMoneyInput(trimmedValue);
  }

  return normalizeDecimalMoneyInput(trimmedValue);
}

/** Field-level correction for an amount the trip currency cannot accept. */
export function expenseAmountHint(currencyCode: string): string {
  const code = normalizeCurrencyCode(currencyCode) || DEFAULT_TRIP_CURRENCY;
  return isZeroDecimalTripCurrency(code)
    ? `Enter a whole amount in ${code}, such as 150000 or 150.000.`
    : `Enter an amount in ${code} with up to two decimals, such as 12.50.`;
}

/** Read back a valid amount in the trip's format, or null while it is incomplete. */
export function readBackExpenseAmount(value: string, currencyCode: string): string | null {
  const { value: normalized } = normalizeExpenseMoneyInput(value, currencyCode);
  if (!normalized || !/[1-9]/.test(normalized)) return null;
  return formatExpenseMoney(normalized, currencyCode);
}

export function toMinorUnits(value: string, wholeCurrency: boolean) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(wholeCurrency ? whole : whole + fraction.padEnd(2, "0"));
}

export function fromMinorUnits(value: bigint, wholeCurrency: boolean) {
  if (wholeCurrency) return value.toString();
  const digits = value.toString().padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function compareTripBudget(dashboard: ExpenseDashboardResponse, memberCount: number) {
  const { budget_estimate: estimate, currency_code: currency, summary } = dashboard;
  const whole = isZeroDecimalTripCurrency(currency);
  const spent = toMinorUnits(summary.total_amount, whole);
  const format = (amount: bigint) => formatExpenseMoney(fromMinorUnits(amount, whole), currency);
  const spending = { spent: format(spent), empty: spent === BigInt(0) };
  if (estimate === null) return { ...spending, budget: null };

  const budget = toMinorUnits(estimate, whole);
  const count = BigInt(memberCount);
  const over = spent > budget;
  return {
    ...spending,
    budget: {
      total: format(budget),
      perPerson: count ? format((budget + count / BigInt(2)) / count) : null,
      status: over ? "Over budget" : spent === budget ? "At budget" : "Remaining",
      difference: format(over ? spent - budget : budget - spent),
      // The meter is decorative. Only convert its bounded width to a number.
      percent: budget ? Number((over ? budget : spent) * BigInt(10000) / budget) / 100 : null,
    },
  };
}

/** Sum exact amounts in the trip's minor units and format the result. */
export function formatAmountSum(amounts: string[], currencyCode: string): string {
  const whole = isZeroDecimalTripCurrency(currencyCode);
  const total = amounts.reduce((sum, amount) => sum + toMinorUnits(amount, whole), BigInt(0));
  return formatExpenseMoney(fromMinorUnits(total, whole), currencyCode);
}

/**
 * Mirror the server's finalize rules: at least one expense, and every expense fully paid in.
 * The server remains authoritative and rechecks under the trip lock.
 */
export function isReadyToFinalize(dashboard: ExpenseDashboardResponse): boolean {
  return dashboard.expense_count > 0 && !/[1-9]/.test(dashboard.summary.missing_amount);
}

export function getExpenseFundingPercent(expenseOrAmounts: ExpenseFundingAmounts): number {
  const paidAmount = parseMoneyAmount(expenseOrAmounts.paid_amount);
  const totalAmount = parseMoneyAmount(expenseOrAmounts.total_amount);

  if (totalAmount <= 0) return 0;

  return clampPercent((paidAmount / totalAmount) * 100);
}

export function getExpenseStatusLabel(status: ExpenseStatus): string {
  return EXPENSE_STATUS_LABELS[status];
}

export function getExpenseStatusTone(status: ExpenseStatus): ExpenseStatusTone {
  return EXPENSE_STATUS_TONES[status];
}

export type SettlementTransferRoleState = {
  isPayer: boolean;
  isRecipient: boolean;
  isSent: boolean;
  isReceived: boolean;
  canMarkSent: boolean;
  canConfirmReceived: boolean;
  actionLabel: string | null;
};

export function hasTransferActivity(transfers: SettlementTransfer[]): boolean {
  return transfers.some((transfer) => transfer.payer_marked_sent_at || transfer.recipient_confirmed_at);
}

export function getSettlementTransferRoleState(
  transfer: SettlementTransfer,
  currentUserId: string,
): SettlementTransferRoleState {
  const isPayer = transfer.payer.id === currentUserId;
  const isRecipient = transfer.recipient.id === currentUserId;
  const isSent = Boolean(transfer.payer_marked_sent_at);
  const isReceived = Boolean(transfer.recipient_confirmed_at);
  const canMarkSent = isPayer && !isSent;
  const canConfirmReceived = isRecipient && isSent && !isReceived;

  return {
    isPayer,
    isRecipient,
    isSent,
    isReceived,
    canMarkSent,
    canConfirmReceived,
    actionLabel: getSettlementActionLabel({ canMarkSent, canConfirmReceived }),
  };
}

export function formatSignedAmount(amount: string, currencyCode: string): string {
  const prefix = Number(amount) > 0 ? "+" : "";
  return prefix + formatExpenseMoney(amount, currencyCode);
}

function getTransferProgress(
  transfers: SettlementTransfer[],
  currentUserId: string,
  currencyCode: string,
): string[] {
  // Group the server's transfers by status in exact hundredths, including whole currencies.
  const totals = new Map<string, bigint>();
  for (const transfer of transfers) {
    const { isPayer, isRecipient, isSent, isReceived } =
      getSettlementTransferRoleState(transfer, currentUserId);
    if (!isPayer && !isRecipient) continue;

    let label = isPayer ? "To send" : "To receive";
    if (isReceived) label = isPayer ? "Paid" : "Received";
    else if (isSent) label = isPayer ? "Awaiting confirmation" : "Awaiting your confirmation";

    const [whole, fraction = ""] = transfer.amount.split(".");
    const amount = BigInt(whole + fraction.padEnd(2, "0"));
    totals.set(label, (totals.get(label) ?? BigInt(0)) + amount);
  }

  return Array.from(totals, ([label, total]) => {
    const digits = total.toString().padStart(3, "0");
    const amount = `${digits.slice(0, -2)}.${digits.slice(-2)}`;
    return `${label} ${formatExpenseMoney(amount, currencyCode)}`;
  });
}

function getViewerBalance(
  response: ExpenseDashboardResponse,
  currentUserId: string | null,
  currencyCode: string,
): ViewerBalance | null {
  if (!currentUserId) return null;
  const net = response.member_balances[currentUserId]?.balance;
  if (net == null) return null;

  const breakdown = {
    personal: formatSignedAmount(response.my_balance.balance, currencyCode),
    held: formatExpenseMoney(response.my_balance.surplus_held ?? "0", currencyCode),
  };

  if (response.settlement?.status === "FINALIZED") {
    return {
      ...breakdown,
      netLabel: "Net at settlement",
      net: formatSignedAmount(net, currencyCode),
      progress: getTransferProgress(response.settlement.transfers, currentUserId, currencyCode),
    };
  }

  if (Number(response.summary.missing_amount) > 0) {
    return {
      ...breakdown,
      netLabel: "Net so far",
      net: formatSignedAmount(net, currencyCode),
      progress: ["Collection incomplete"],
    };
  }

  const amount = formatExpenseMoney(net.replace(/^-/, ""), currencyCode);
  const direction = Number(net) < 0 ? "pay" : "receive";
  return {
    ...breakdown,
    netLabel: "Estimated net",
    net: Number(net) === 0 ? "No transfer expected" : `You would ${direction} ${amount}`,
    progress: [],
  };
}

export function summarizeExpenseDashboard(
  response: ExpenseDashboardResponse,
  currentUserId: string | null,
): ExpenseDashboardMoneySummary {
  const currencyCode = response.currency_code || DEFAULT_TRIP_CURRENCY;

  return {
    currencyCode,
    formattedTotal: formatExpenseMoney(response.summary.total_amount, currencyCode),
    formattedPaid: formatExpenseMoney(response.summary.paid_amount, currencyCode),
    formattedMissing: formatExpenseMoney(response.summary.missing_amount, currencyCode),
    formattedSurplus: formatExpenseMoney(response.summary.surplus_amount, currencyCode),
    fundingPercent: getExpenseFundingPercent(response.summary),
    balance: getViewerBalance(response, currentUserId, currencyCode),
  };
}

const EXPENSE_STATUS_LABELS: Record<ExpenseStatus, string> = {
  UNDERFUNDED: "Underfunded",
  FUNDED: "Funded",
  OVERFUNDED: "Overfunded",
};

const EXPENSE_STATUS_TONES: Record<ExpenseStatus, ExpenseStatusTone> = {
  UNDERFUNDED: "warning",
  FUNDED: "success",
  OVERFUNDED: "danger",
};

function parseMoneyAmount(amount: string | number): number {
  const numericAmount = typeof amount === "number" ? amount : Number.parseFloat(amount);
  return Number.isFinite(numericAmount) ? numericAmount : 0;
}

function normalizeZeroDecimalMoneyInput(value: string): NormalizedExpenseMoneyInput {
  const groups = value.split(/[.,\s]+/);
  if (groups.some((group) => group === "" || !/^\d+$/.test(group))) {
    return { value: null, error: "Invalid amount." };
  }

  if (groups.length === 1) return { value: groups[0], error: null };

  const [firstGroup, ...restGroups] = groups;
  const isValidGroupedInput =
    firstGroup.length >= 1 &&
    firstGroup.length <= 3 &&
    restGroups.every((group) => group.length === 3);

  if (!isValidGroupedInput) return { value: null, error: "Invalid amount." };

  return { value: groups.join(""), error: null };
}

function normalizeDecimalMoneyInput(value: string): NormalizedExpenseMoneyInput {
  const decimalMoneyPattern = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/;

  if (!decimalMoneyPattern.test(value)) {
    return { value: null, error: "Invalid amount." };
  }

  return { value: value.replace(/,/g, ""), error: null };
}

function clampPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 0;

  return Math.min(100, Math.max(0, percent));
}

function getSettlementActionLabel({
  canMarkSent,
  canConfirmReceived,
}: Pick<SettlementTransferRoleState, "canMarkSent" | "canConfirmReceived">): string | null {
  if (canMarkSent) return "I sent it";
  if (canConfirmReceived) return "I received it";

  return null;
}
