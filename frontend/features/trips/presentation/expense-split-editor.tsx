"use client";

import { type ReactNode, useId } from "react";

import type { SplitDraft } from "@/features/trips/domain/expense-split";
import { formatExpenseMoney } from "@/features/trips/domain/expenses-money";
import type { ExpensePerson } from "@/features/trips/domain/expenses-types";
import { Input } from "@/shared/ui/input";

const methods = [
  ["EQUAL", "Equal"],
  ["PERCENTAGE", "Percentages"],
  ["AMOUNT", "Amounts"],
] as const;

type Props = {
  draft: SplitDraft;
  onChange: (draft: SplitDraft) => void;
  people: (ExpensePerson & { departed?: boolean })[];
  selected: Set<string>;
  onToggle: (id: string, checked: boolean) => void;
  payerId?: string;
  currency: string;
  preview: { shares: Map<string, string>; error: string | null };
  children: ReactNode;
};

export function ExpenseSplitEditor({
  draft, onChange, people, selected, onToggle, payerId, currency, preview, children,
}: Props) {
  const group = useId();
  const mode = draft.mode;
  const percentage = mode === "PERCENTAGE";

  return (
    <>
      <div className="flex gap-1 rounded-lg bg-muted p-1">
        {methods.map(([key, label]) => (
          <label key={key} className="flex-1 cursor-pointer">
            <input type="radio" name={group} className="peer sr-only" value={key} checked={mode === key}
              onChange={() => onChange({ ...draft, mode: key })} />
            <span className="flex min-h-10 items-center justify-center rounded-md text-sm font-medium text-muted-foreground peer-checked:bg-background peer-checked:text-foreground peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
              {label}
            </span>
          </label>
        ))}
      </div>
      {children}
      <div className={`divide-y overflow-y-auto rounded-md border ${mode === "EQUAL" ? "max-h-44" : "max-h-56"}`}>
        {people.map((person) => {
          const checked = selected.has(person.id);
          const share = preview.shares.get(person.id);
          const payer = person.id === payerId;
          return (
            <div key={person.id} className="flex min-h-11 items-center gap-2 px-2 text-sm hover:bg-muted/50 focus-within:bg-muted">
              <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 py-1">
                <input
                  type="checkbox" className="size-5 shrink-0 accent-primary"
                  checked={checked} disabled={payer}
                  onChange={(event) => onToggle(person.id, event.target.checked)}
                />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {person.display_name}{person.departed && " (left trip)"}{payer && " (you, payer)"}
                  <span className="block text-xs text-muted-foreground">{person.identify_tag}</span>
                </span>
                {mode === "EQUAL" && share && (
                  <span className="max-w-1/2 text-right font-medium tabular-nums [overflow-wrap:anywhere]">
                    {formatExpenseMoney(share, currency)}
                  </span>
                )}
              </label>
              {mode !== "EQUAL" && checked && (
                <div className="w-32 max-w-1/2 py-1 text-right sm:w-40">
                  <div className="flex items-center gap-1">
                    <Input
                      aria-label={`${percentage ? "Percentage" : "Amount"} for ${person.display_name} ${person.identify_tag ?? ""}`}
                      aria-describedby={`${group}-summary`}
                      inputMode="decimal" autoComplete="off" maxLength={20}
                      className="h-11 min-w-0 px-2 text-right tabular-nums"
                      value={draft[mode][person.id] ?? ""}
                      onChange={(event) => onChange({
                        ...draft, [mode]: { ...draft[mode], [person.id]: event.target.value },
                      })}
                    />
                    <span className="text-xs text-muted-foreground">{percentage ? "%" : currency}</span>
                  </div>
                  <span className="mt-1 block min-h-4 text-xs font-medium tabular-nums [overflow-wrap:anywhere]">
                    {share && formatExpenseMoney(share, currency)}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {mode === "EQUAL" && preview.shares.size > 0 && (
        <p role="status" className="text-xs text-muted-foreground">
          Shares add up to the total. Any leftover unit goes to the first participants in the saved split order.
        </p>
      )}
      {mode !== "EQUAL" && (
        <p id={`${group}-summary`} role="status" className="text-xs text-muted-foreground">
          {preview.error ?? (preview.shares.size
            ? percentage ? "100% assigned. Extra units go to the largest fractions." : "Shares match the total."
            : "Enter the total and each person’s share.")}
        </p>
      )}
    </>
  );
}
