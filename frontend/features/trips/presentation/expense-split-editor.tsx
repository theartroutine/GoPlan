"use client";

import { memo, type ReactNode, type SetStateAction, useId } from "react";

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
  onChange: (draft: SetStateAction<SplitDraft>) => void;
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
              onChange={() => onChange((current) => ({ ...current, mode: key }))} />
            <span className="flex min-h-10 items-center justify-center rounded-md text-sm font-medium text-muted-foreground peer-checked:bg-background peer-checked:text-foreground peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
              {label}
            </span>
          </label>
        ))}
      </div>
      {children}
      <div className={`divide-y overflow-y-auto rounded-md border ${mode === "EQUAL" ? "max-h-44" : "max-h-56"}`}>
        {people.map((person) => (
          <SplitRow
            key={person.id}
            id={person.id} displayName={person.display_name} identifyTag={person.identify_tag}
            departed={person.departed} payer={person.id === payerId}
            checked={selected.has(person.id)} share={preview.shares.get(person.id)}
            mode={mode} value={mode === "EQUAL" ? "" : draft[mode][person.id] ?? ""}
            group={group} currency={currency} onChange={onChange} onToggle={onToggle}
          />
        ))}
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

type SplitMemberProps = Pick<Props, "onToggle"> & {
  id: string;
  displayName: string;
  identifyTag: string | null;
  departed?: boolean;
  payer: boolean;
  checked: boolean;
};

type SplitRowProps = SplitMemberProps & Pick<Props, "onChange" | "currency"> & {
  share: string | undefined;
  mode: SplitDraft["mode"];
  value: string;
  group: string;
};

const SplitRow = memo(function SplitRow({
  id, displayName, identifyTag, departed, payer, checked, share, mode, value,
  group, currency, onChange, onToggle,
}: SplitRowProps) {
  const percentage = mode === "PERCENTAGE";
  return (
    <div className="flex min-h-11 items-center gap-2 px-2 text-sm hover:bg-muted/50 focus-within:bg-muted">
      <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 py-1">
        <SplitMember
          id={id} displayName={displayName} identifyTag={identifyTag}
          departed={departed} payer={payer} checked={checked} onToggle={onToggle}
        />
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
              aria-label={`${percentage ? "Percentage" : "Amount"} for ${displayName} ${identifyTag ?? ""}`}
              aria-describedby={`${group}-summary`}
              inputMode="decimal" autoComplete="off" maxLength={20}
              className="h-11 min-w-0 px-2 text-right tabular-nums"
              value={value}
              onChange={(event) => {
                const next = event.target.value;
                onChange((current) => ({
                  ...current, [mode]: { ...current[mode], [id]: next },
                }));
              }}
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
});

// A new allocation can change every share without changing the checkboxes or names.
const SplitMember = memo(function SplitMember({
  id, displayName, identifyTag, departed, payer, checked, onToggle,
}: SplitMemberProps) {
  return (
    <>
      <input
        type="checkbox" className="size-5 shrink-0 accent-primary"
        checked={checked} disabled={payer}
        onChange={(event) => onToggle(id, event.target.checked)}
      />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {displayName}{departed && " (left trip)"}{payer && " (you, payer)"}
        <span className="block text-xs text-muted-foreground">{identifyTag}</span>
      </span>
    </>
  );
});
