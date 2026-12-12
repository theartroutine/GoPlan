import type { ExpenseDetailResponse, SplitMode, SplitPayload } from "./expenses-types";
import { formatExpenseMoney, normalizeExpenseMoneyInput } from "./expenses-money";
import { isZeroDecimalTripCurrency } from "./money";
import type { TripMemberItem } from "./types";

export type SplitDraft = {
  mode: SplitMode;
  PERCENTAGE: Record<string, string>;
  AMOUNT: Record<string, string>;
};

export function initialSplit(expense?: ExpenseDetailResponse | null): SplitDraft {
  const draft: SplitDraft = { mode: expense?.split_mode ?? "EQUAL", PERCENTAGE: {}, AMOUNT: {} };
  if (expense && draft.mode !== "EQUAL") {
    for (const row of expense.participants) {
      draft[draft.mode][row.user_id] = draft.mode === "PERCENTAGE" ? row.percentage ?? "" : row.share_amount;
    }
  }
  return draft;
}

export const splitLabel = {
  EQUAL: "Equal split", PERCENTAGE: "Percentage split", AMOUNT: "Exact amounts",
};

function units(value: string, wholeCurrency: boolean) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(wholeCurrency ? whole : whole + fraction.padEnd(2, "0"));
}

function decimal(value: bigint, wholeCurrency: boolean) {
  if (wholeCurrency) return value.toString();
  const digits = value.toString().padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function previewShares(input: string, currency: string, ids: string[]) {
  return previewSplit(input, currency, ids, initialSplit()).shares;
}

export function previewSplit(input: string, currency: string, ids: string[], draft: SplitDraft) {
  const shares = new Map<string, string>();
  const { value } = normalizeExpenseMoneyInput(input, currency);
  const whole = isZeroDecimalTripCurrency(currency);
  const total = value && value.split(".")[0].length <= 12 ? units(value, whole) : BigInt(0);
  const mode = draft.mode;
  const payload: SplitPayload = {};
  if (!ids.length || !total) return { shares, payload, error: null };

  if (mode === "EQUAL") {
    const count = BigInt(ids.length);
    const base = total / count;
    const remainder = total % count;
    ids.forEach((id, i) => shares.set(id, decimal(BigInt(i) < remainder ? base + BigInt(1) : base, whole)));
    return { shares, payload, error: null };
  }

  const percent = mode === "PERCENTAGE";
  const values = [];
  const amounts: bigint[] = [];
  let sum = BigInt(0);
  for (const id of ids) {
    const raw = draft[mode][id]?.trim() ?? "";
    const normalized = percent
      ? (/^\d{1,3}(?:\.\d{1,2})?$/.test(raw) ? raw : null)
      : normalizeExpenseMoneyInput(raw, currency).value;
    if (!normalized || normalized.split(".")[0].length > 12) {
      const error = percent
        ? "Enter a percentage for each person, with up to two decimal places."
        : `Enter a valid ${currency} share for each person, including zero.`;
      return { shares, payload, error };
    }
    const amount = units(normalized, !percent && whole);
    values.push({ user_id: id, value: normalized });
    amounts.push(amount);
    sum += amount;
  }
  const target = percent ? BigInt(10000) : total;
  if (sum !== target) {
    const diff = sum > target ? sum - target : target - sum;
    const amount = percent ? `${decimal(diff, false)}%` : formatExpenseMoney(decimal(diff, whole), currency);
    const error = sum > target ? `Over by ${amount}.` : `${amount} left to assign.`;
    return { shares, payload, error };
  }
  if (percent) {
    // Largest remainders first, with stable ties in the saved participant order.
    let remaining = total;
    const ranked = amounts.map((amount, i) => {
      const numerator = amount * total;
      amounts[i] = numerator / target;
      remaining -= amounts[i];
      return { i, remainder: numerator % target };
    }).sort((a, b) => Number(b.remainder - a.remainder));
    for (const { i } of ranked.slice(0, Number(remaining))) amounts[i] += BigInt(1);
  }
  ids.forEach((id, i) => shares.set(id, decimal(amounts[i], whole)));
  payload.split_mode = mode;
  payload.split_values = values;
  return { shares, payload, error: null };
}

export function expenseSelection(
  members: TripMemberItem[],
  expense: ExpenseDetailResponse | null,
  selected: Set<string>,
  collectorId: string,
) {
  // Trip detail returns active members in the same order used by the split service.
  const activeIds = members.map(({ user }) => user.id);
  const active = new Set(activeIds);
  const saved = expense?.participants ?? [];
  const original = saved.map((row) => row.user_id);
  const departed = saved.filter((row) => !active.has(row.user_id));
  const changed = !expense || original.length !== selected.size || original.some((id) => !selected.has(id));
  const ids = changed ? activeIds.filter((id) => selected.has(id)) : original;
  const removedPayer = saved.find((row) =>
    !selected.has(row.user_id) && /[1-9]/.test(row.contributed_amount),
  );

  let error = null;
  if (!selected.size) {
    error = "Select at least one participant.";
  } else if (removedPayer) {
    error = `Keep ${removedPayer.display_name} in the split or correct their contribution first.`;
  } else if (changed && departed.some((row) => selected.has(row.user_id))) {
    error = "To change the split, deselect former members or keep the original group.";
  } else if (!selected.has(collectorId)) {
    error = "Include the collector in the split or choose another collector.";
  }
  return { activeIds, changed, departed, ids, original, error };
}
