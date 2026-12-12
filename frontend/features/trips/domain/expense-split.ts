import type { ExpenseDetailResponse } from "./expenses-types";
import { normalizeExpenseMoneyInput } from "./expenses-money";
import { isZeroDecimalTripCurrency } from "./money";
import type { TripMemberItem } from "./types";

export function previewShares(input: string, currency: string, ids: string[]) {
  const shares = new Map<string, string>();
  const { value } = normalizeExpenseMoneyInput(input, currency);
  if (!value || !ids.length) return shares;
  const [whole, fraction = ""] = value.split(".");
  if (whole.length > 12) return shares;
  const wholeCurrency = isZeroDecimalTripCurrency(currency);
  const units = BigInt(wholeCurrency ? whole : whole + fraction.padEnd(2, "0"));
  if (!units) return shares;
  const count = BigInt(ids.length);
  const base = units / count;
  const remainder = units % count;
  ids.forEach((id, index) => {
    const share = BigInt(index) < remainder ? base + BigInt(1) : base;
    const digits = share.toString().padStart(3, "0");
    shares.set(id, wholeCurrency ? share.toString() : `${digits.slice(0, -2)}.${digits.slice(-2)}`);
  });
  return shares;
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
