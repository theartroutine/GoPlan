"use client";

import { getExpenseRowProblem } from "@/features/trips/domain/expense-overview";
import type { ExpenseListItem } from "@/features/trips/domain/expenses-types";
import { formatExpenseMoney } from "@/features/trips/domain/expenses-money";
import { cn } from "@/shared/lib/utils";
import { UserAvatar } from "@/shared/ui/user-avatar";

type ExpenseListRowProps = {
  expense: ExpenseListItem;
  /** The expense named in the URL. */
  selected: boolean;
  /** Its details are open, so the row is visibly marked. */
  active?: boolean;
  /** Says "You" for the viewer's own collections. */
  currentUserId?: string | null;
  onSelect: () => void;
};

/** One ledger line: what, who collected it, how much, and a problem only when there is one. */
export function ExpenseListRow({ expense, selected, active = selected, currentUserId, onSelect }: ExpenseListRowProps) {
  const problem = getExpenseRowProblem(expense);
  const collector = expense.collector;

  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`Open ${expense.title}`}
      onClick={onSelect}
      className={cn(
        "grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-5 py-3.5 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        active ? "bg-secondary" : "hover:bg-secondary/60",
      )}
    >
      <span className="min-w-0 truncate text-[0.9375rem] font-semibold">{expense.title}</span>
      <span className="text-right text-[0.9375rem] font-semibold tabular-nums wrap-anywhere">
        <span className="sr-only">Total </span>
        {formatExpenseMoney(expense.total_amount, expense.currency_code)}
      </span>
      <span className="flex min-w-0 items-center gap-2 text-sm">
        <UserAvatar user={{ ...collector, avatar_url: null }} size="sm" className="size-5 text-[0.625rem]" />
        <span className="truncate">
          <span className="sr-only">Collector </span>
          {collector.id === currentUserId ? "You" : collector.display_name}
        </span>
      </span>
      <span className="text-right text-sm font-semibold text-amber-800 tabular-nums wrap-anywhere dark:text-amber-400">
        {problem && <><span className="sr-only">Status </span>{problem}</>}
      </span>
    </button>
  );
}
