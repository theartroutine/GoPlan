"use client";

import { LockKeyhole } from "lucide-react";

import type { ExpenseListItem } from "@/features/trips/domain/expenses-types";
import {
  formatExpenseMoney,
  getExpenseStatusLabel,
  getExpenseStatusTone,
} from "@/features/trips/domain/expenses-money";
import { cn } from "@/shared/lib/utils";

/** Shared by the row and the desktop column labels so headings stay aligned. */
export const EXPENSE_LIST_COLUMNS =
  "md:grid-cols-[minmax(180px,2fr)_minmax(96px,0.8fr)_minmax(96px,0.8fr)_minmax(112px,0.9fr)_minmax(120px,1fr)]";

type ExpenseListRowProps = {
  expense: ExpenseListItem;
  selected: boolean;
  onSelect: () => void;
};

export function ExpenseListRow({ expense, selected, onSelect }: ExpenseListRowProps) {
  const tone = getExpenseStatusTone(expense.status);
  const statusMessage = getStatusMessage(expense);

  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`Open ${expense.title}`}
      onClick={onSelect}
      className={cn(
        "grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-b border-border px-3 py-3 text-left outline-none transition-colors duration-150 last:border-b-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        EXPENSE_LIST_COLUMNS,
        "md:items-center md:gap-4",
        selected ? "bg-muted/70" : "bg-card hover:bg-muted/40",
      )}
    >
      <div className="order-1 flex min-w-0 items-start gap-2 md:order-none">
        <span
          aria-hidden="true"
          className={cn(
            "mt-1.5 size-2 shrink-0 rounded-full",
            tone === "success" && "bg-emerald-500",
            tone === "warning" && "bg-amber-500",
            tone === "danger" && "bg-rose-500",
          )}
        />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-semibold text-foreground">{expense.title}</span>
            {expense.locked && (
              <LockKeyhole className="size-3.5 shrink-0 text-muted-foreground" aria-label="Locked" />
            )}
          </div>
          <p
            className={cn(
              "mt-0.5 truncate text-xs",
              tone === "success" ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400",
            )}
          >
            {statusMessage}
          </p>
        </div>
      </div>

      <div className="order-2 min-w-0 text-right md:order-none">
        <p className="sr-only">Total</p>
        <p className="text-sm font-semibold tabular-nums text-foreground wrap-anywhere">
          {formatExpenseMoney(expense.total_amount, expense.currency_code)}
        </p>
      </div>
      <div className="order-4 min-w-0 text-right md:order-none">
        <p className="text-xs text-muted-foreground tabular-nums wrap-anywhere md:text-sm md:font-semibold md:text-foreground">
          <span className="md:sr-only">Collected </span>
          {formatExpenseMoney(expense.paid_amount, expense.currency_code)}
        </p>
      </div>

      <div className="order-3 min-w-0 pl-4 md:order-none md:pl-0">
        <p className="sr-only">Status</p>
        <p
          className={cn(
            "truncate text-xs font-semibold md:text-sm",
            tone === "success" && "text-emerald-700 dark:text-emerald-300",
            tone === "warning" && "text-amber-700 dark:text-amber-300",
            tone === "danger" && "text-rose-700 dark:text-rose-300",
          )}
        >
          {getExpenseStatusLabel(expense.status)}
        </p>
      </div>

      <div className="order-5 col-span-2 min-w-0 pl-4 text-xs text-muted-foreground md:order-none md:col-span-1 md:pl-0 md:text-sm">
        <p className="truncate">
          <span className="md:sr-only">Collector </span>
          <span className="font-medium text-foreground">{expense.collector.display_name}</span>
        </p>
        {expense.collector.identify_tag && (
          <p className="hidden truncate text-xs text-muted-foreground md:block">{expense.collector.identify_tag}</p>
        )}
      </div>
    </button>
  );
}

function getStatusMessage(expense: ExpenseListItem): string {
  if (expense.status === "UNDERFUNDED") {
    return `Missing ${formatExpenseMoney(expense.missing_amount, expense.currency_code)}`;
  }
  if (expense.status === "OVERFUNDED") {
    return `Surplus ${formatExpenseMoney(expense.surplus_amount, expense.currency_code)}, needs reconciliation`;
  }
  return expense.description || "Funded";
}
