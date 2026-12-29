"use client";

import { memo } from "react";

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
  onSelect: (expenseId: string) => void;
};

/** Columns shared with the ledger header, so amounts line up in one column. */
export const LEDGER_COLUMNS = "@xl:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_10rem]";

/** One ledger line: what, who collected it, how much, and a problem only when there is one. */
export const ExpenseListRow = memo(function ExpenseListRow({
  expense,
  selected,
  active = selected,
  currentUserId,
  onSelect,
}: ExpenseListRowProps) {
  const problem = getExpenseRowProblem(expense);
  const collector = expense.collector;
  const id = `expense-row-${expense.id}`;

  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`Open ${expense.title}`}
      aria-describedby={`${id}-amount ${id}-collector${problem ? ` ${id}-problem` : ""}`}
      onClick={() => onSelect(expense.id)}
      className={cn(
        // Rows sit inside the card margin like ledger lines; the highlight reaches a little past the text.
        "-mx-2 grid w-[calc(100%+1rem)] min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 @max-[18rem]:grid-cols-1 rounded-md px-2 py-3 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
        LEDGER_COLUMNS,
        active ? "bg-secondary" : "hover:bg-secondary/60",
      )}
    >
      <span className="min-w-0 truncate text-[0.9375rem] font-medium @max-[18rem]:whitespace-normal @max-[18rem]:wrap-anywhere">{expense.title}</span>
      <span
        id={`${id}-amount`}
        className="text-right text-[0.9375rem] font-semibold tabular-nums wrap-anywhere @xl:col-start-3 @xl:row-start-1"
      >
        <span className="sr-only">Total </span>
        {formatExpenseMoney(expense.total_amount, expense.currency_code)}
      </span>
      <span className="flex min-w-0 items-center gap-2 text-sm @xl:col-start-2 @xl:row-start-1 @xl:text-[0.9375rem]">
        <UserAvatar user={{ ...collector, avatar_url: null }} size="sm" className="size-5 text-[0.625rem]" />
        <span id={`${id}-collector`} className="truncate">
          <span className="sr-only">Collector </span>
          {collector.id === currentUserId ? "You" : collector.display_name}
        </span>
      </span>
      {problem && (
        <span
          id={`${id}-problem`}
          className="text-right text-sm font-semibold text-warning tabular-nums wrap-anywhere @xl:col-start-3"
        >
          <span className="sr-only">Status </span>
          {problem}
        </span>
      )}
    </button>
  );
});
