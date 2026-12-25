"use client";

import { Check, LockKeyhole, Pencil, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { getExpenseCoverNote, getExpenseRowProblem } from "@/features/trips/domain/expense-overview";
import type {
  ExpenseDetailResponse,
  ExpenseListItem,
} from "@/features/trips/domain/expenses-types";
import { formatExpenseMoney, getExpenseFundingPercent } from "@/features/trips/domain/expenses-money";
import { ContributionEditor } from "@/features/trips/presentation/contribution-editor";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import { UserAvatar } from "@/shared/ui/user-avatar";

type ExpenseDetailPanelProps = {
  className?: string;
  /** The close control of whatever frame holds the panel, placed beside the title. */
  action?: ReactNode;
  expense: ExpenseListItem | null;
  detail: ExpenseDetailResponse | null;
  detailLoading: boolean;
  detailError: string | null;
  /** A read failed, or an answer showed that writing is not allowed. Later reads have not cleared it. */
  noActions?: boolean;
  tripId: string;
  mutationLockReason: "settlement" | "terminal" | null;
  onContributionChanged: (expenseId: string) => void | Promise<void>;
  onEditExpense: (expense: ExpenseDetailResponse) => void;
  /** An unsaved edit of this expense is waiting to be resumed. */
  editDraft?: boolean;
  onDeleteExpense: (expense: ExpenseListItem | ExpenseDetailResponse) => void;
};

export function ExpenseDetailPanel({
  className,
  action,
  expense,
  detail,
  detailLoading,
  detailError,
  noActions,
  tripId,
  mutationLockReason,
  onContributionChanged,
  onEditExpense,
  editDraft,
  onDeleteExpense,
}: ExpenseDetailPanelProps) {
  if (!expense) {
    return (
      <aside
        aria-label="Expense details"
        className={cn(
          "flex min-h-32 items-center justify-center rounded-lg border border-dashed border-border bg-card",
          className,
        )}
      >
        <p className="text-sm text-muted-foreground">Select an expense to view details.</p>
      </aside>
    );
  }

  const matchedDetail = detail?.id === expense.id ? detail : null;
  const displayExpense = matchedDetail ?? expense;
  const currency = displayExpense.currency_code;
  const fundingPercent = getExpenseFundingPercent(displayExpense);
  const isLocked = displayExpense.locked || mutationLockReason !== null;
  const canManageExpense = matchedDetail?.permissions.can_manage_expenses ?? false;
  // A refresh keeps Edit and Delete, so focus and key presses are not lost. Their dialogs hold
  // back saving and deleting until the refresh ends.
  const canMutateExpense = canManageExpense && !isLocked && !detailError && !noActions;
  const problem = getExpenseRowProblem(displayExpense);
  const coverNote = matchedDetail ? getExpenseCoverNote(matchedDetail, mutationLockReason === "settlement") : null;

  return (
    <aside aria-label="Expense details" className={cn("overflow-hidden rounded-lg border border-border bg-card", className)}>
      {/* Re-animate when another expense is shown in the same panel. */}
      <div key={expense.id} className="animate-in fade-in-0 duration-200 motion-reduce:animate-none">
        <div className="px-5 pt-5 pb-4 sm:px-6">
          <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
            <h2
              tabIndex={-1}
              data-expense-detail-title
              aria-label={`Details for ${displayExpense.title}`}
              className="min-w-0 flex-1 text-xl leading-tight font-semibold wrap-anywhere outline-none"
            >
              {displayExpense.title}
            </h2>
            {isLocked && (
              <span
                title={getMutationLockNotice(mutationLockReason)}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-secondary px-2.5 text-sm font-medium"
              >
                <LockKeyhole aria-hidden="true" className="size-3.5" />
                Locked
                <span className="sr-only">{getMutationLockNotice(mutationLockReason)}</span>
              </span>
            )}
            {action && <div className="-mt-1 -mr-2 shrink-0">{action}</div>}
          </div>
          {displayExpense.description && (
            <p className="mt-1.5 text-[0.9375rem] wrap-anywhere">{displayExpense.description}</p>
          )}

          <p className="mt-4 text-[2rem] leading-tight font-semibold tracking-tight tabular-nums wrap-anywhere">
            {formatExpenseMoney(displayExpense.total_amount, currency)}
          </p>
          <div className="mt-2 flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[0.9375rem]">
            <span className="flex min-w-0 items-center gap-2">
              <UserAvatar user={{ ...displayExpense.collector, avatar_url: null }} size="sm" className="size-6 text-[0.625rem]" />
              <span className="wrap-anywhere">Collected by {displayExpense.collector.display_name}</span>
            </span>
            {problem ? (
              <span className="font-semibold text-warning tabular-nums">{problem}</span>
            ) : (
              <span className="inline-flex items-center gap-1 font-semibold text-success">
                <Check aria-hidden="true" className="size-4" />
                Fully paid in
              </span>
            )}
          </div>

          {displayExpense.status === "UNDERFUNDED" && (
            <div className="mt-4">
              <div
                role="meter"
                aria-label="Paid in"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(fundingPercent)}
                className="h-2.5 overflow-hidden rounded-full bg-secondary"
              >
                <div
                  className="h-full rounded-full bg-foreground transition-[width] duration-500 ease-out motion-reduce:transition-none"
                  style={{ width: `${Math.min(fundingPercent, 100)}%` }}
                />
              </div>
              <p className="mt-2 text-[0.9375rem] tabular-nums">
                <span className="font-semibold">{formatExpenseMoney(displayExpense.paid_amount, currency)}</span> of{" "}
                {formatExpenseMoney(displayExpense.total_amount, currency)} paid in
              </p>
            </div>
          )}

          {canMutateExpense && matchedDetail && (
            <div className="mt-4 flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={editDraft ? "Resume expense edit" : "Edit expense"}
                onClick={() => onEditExpense(matchedDetail)}
              >
                <Pencil className="size-3.5" />
                {editDraft ? "Resume edit" : "Edit"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                aria-label="Delete expense"
                onClick={() => onDeleteExpense(displayExpense)}
              >
                <Trash2 className="size-3.5" />
                Delete
              </Button>
            </div>
          )}
        </div>

        {(detailLoading || matchedDetail || detailError) && (
          <div className="border-t border-border">
            {matchedDetail ? (
              <ContributionEditor
                detail={matchedDetail}
                tripId={tripId}
                canManageExpenses={matchedDetail.permissions.can_manage_expenses}
                mutationLocked={detailLoading || mutationLockReason !== null}
                onChanged={onContributionChanged}
              />
            ) : detailError ? (
              <p role="alert" className="px-5 py-4 text-sm font-medium text-destructive sm:px-6">{detailError}</p>
            ) : (
              <ContributionSkeleton />
            )}
          </div>
        )}

        {coverNote && <p className="mx-5 border-t border-border py-4 text-[0.9375rem] sm:mx-6">{coverNote}</p>}
      </div>
    </aside>
  );
}

function getMutationLockNotice(reason: "settlement" | "terminal" | null): string {
  if (reason === "terminal") {
    return "This trip is completed or cancelled. Expenses can no longer be changed.";
  }

  if (reason === "settlement") {
    return "Expenses and contributions are locked while the settlement is finalized.";
  }

  return "This expense is locked and cannot be changed.";
}

function ContributionSkeleton() {
  return (
    <div className="px-5 py-3">
      <div className="h-2.5 w-16 animate-pulse rounded bg-muted" />
      <div className="mt-3 divide-y divide-border">
        {[0, 1].map((i) => (
          <div key={i} className="py-2.5">
            <div className="h-4 w-28 animate-pulse rounded bg-muted" />
            <div className="mt-2 grid grid-cols-3 gap-x-2">
              {[0, 1, 2].map((j) => (
                <div key={j} className="space-y-1">
                  <div className="h-2.5 w-10 animate-pulse rounded bg-muted" />
                  <div className="h-3.5 w-14 animate-pulse rounded bg-muted" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
