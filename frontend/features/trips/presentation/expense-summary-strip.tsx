"use client";

import Link from "next/link";

import type { ExpenseDashboardResponse } from "@/features/trips/domain/expenses-types";
import { compareTripBudget, summarizeExpenseDashboard } from "@/features/trips/domain/expenses-money";
import { cn } from "@/shared/lib/utils";

type ExpenseSummaryStripProps = {
  dashboard: ExpenseDashboardResponse;
  currentUserId: string | null;
  memberCount: number;
  /** Where the captain can set or change the budget, or null when they cannot. */
  budgetHref: string | null;
  /** "stale" keeps the last loaded amounts visible but marks them unverified. */
  freshness?: "current" | "updating" | "stale";
};

export function ExpenseSummaryStrip({
  dashboard,
  currentUserId,
  memberCount,
  budgetHref,
  freshness = "current",
}: ExpenseSummaryStripProps) {
  const s = summarizeExpenseDashboard(dashboard, currentUserId);
  const { balance } = s;
  const budget = compareTripBudget(dashboard, memberCount).budget;
  const over = budget?.status === "Over budget";
  const finalized = dashboard.settlement?.status === "FINALIZED";
  const stale = freshness === "stale";

  return (
    <section aria-label="Expense summary" aria-busy={freshness === "updating"} className="min-w-0 space-y-5">
      {freshness !== "current" && (
        <p role="status" className={cn("text-sm", stale ? "font-medium text-destructive" : "text-muted-foreground")}>
          {stale
            ? "Showing the last loaded amounts. They may be out of date until the page refreshes."
            : "Updating amounts…"}
        </p>
      )}
      <div className={cn("grid min-w-0 gap-x-10 gap-y-6 md:grid-cols-2", stale && "opacity-60")}>
        <div className="min-w-0">
          <h2 className="text-sm text-muted-foreground">Total spending</h2>
          <p className="mt-1 text-[2rem] leading-tight font-semibold tracking-tight tabular-nums wrap-anywhere">
            {s.formattedTotal}
          </p>
          <p className="mt-1 text-[0.8125rem] text-muted-foreground">
            Recorded expenses only. Pending proposals are not included.
          </p>

          <div className="mt-4 min-w-0">
            {budget ? (
              <>
                {budget.percent != null && (
                  <div
                    role="meter"
                    aria-label="Budget used"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={budget.percent}
                    aria-valuetext={`${s.formattedTotal} spent of ${budget.total}`}
                    className="mb-3 h-1.5 overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className={cn(
                        "h-full rounded-full motion-safe:transition-[width] motion-safe:duration-200",
                        over ? "bg-destructive" : "bg-foreground/70",
                      )}
                      style={{ width: `${budget.percent}%` }}
                    />
                  </div>
                )}
                <dl className="space-y-1 text-sm tabular-nums">
                  <AmountRow label="Budget" value={budget.total} />
                  <AmountRow
                    label={budget.status}
                    value={budget.difference}
                    strong
                    className={over ? "text-destructive" : undefined}
                  />
                </dl>
              </>
            ) : (
              <div className="flex flex-wrap items-center gap-x-3 text-sm">
                <p className="text-muted-foreground">No budget set</p>
                {budgetHref && (
                  <Link
                    href={budgetHref}
                    prefetch={false}
                    className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
                  >
                    Set a budget
                  </Link>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="min-w-0">
          <h2 className="text-sm text-muted-foreground">Money collected for expenses</h2>
          <div className="mt-3 flex items-center gap-3">
            <div
              aria-hidden="true"
              className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full rounded-full bg-foreground/70 motion-safe:transition-[width] motion-safe:duration-200"
                style={{ width: `${s.fundingPercent}%` }}
              />
            </div>
            <span className="text-sm font-semibold tabular-nums">{Math.round(s.fundingPercent)}%</span>
          </div>
          <dl className="mt-3 space-y-1 text-sm tabular-nums">
            <AmountRow label="Collected" value={s.formattedPaid} />
            <AmountRow label="Missing" value={s.formattedMissing} />
            <AmountRow label="Overfunded" value={s.formattedSurplus} />
          </dl>
        </div>
      </div>

      <div className={cn("min-w-0 border-t border-border pt-4", stale && "opacity-60")}>
        <h2 className="text-sm font-semibold">Your balance</h2>
        <p className="mt-0.5 text-[0.8125rem] text-muted-foreground">
          Only your own money. These amounts are not group totals.
        </p>
        {balance ? (
          <dl className="mt-3 grid gap-x-10 gap-y-3 text-sm tabular-nums sm:grid-cols-3">
            <div className="min-w-0">
              <dt className="text-muted-foreground">Paid vs. your share</dt>
              <dd className="mt-0.5 font-semibold wrap-anywhere">{balance.personal}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-muted-foreground">{finalized ? "Group funds you held" : "Group funds held"}</dt>
              <dd className="mt-0.5 font-semibold wrap-anywhere">{balance.held}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-muted-foreground">{balance.netLabel}</dt>
              <dd className="mt-0.5 font-semibold wrap-anywhere">{balance.net}</dd>
              {balance.progress.map((status) => (
                <dd key={status} className="mt-0.5 text-[0.8125rem] wrap-anywhere text-muted-foreground">
                  {status}
                </dd>
              ))}
            </div>
          </dl>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            {dashboard.expenses.length > 0 ? "Balance unavailable" : "Your balance appears after the first expense."}
          </p>
        )}
      </div>
    </section>
  );
}

function AmountRow({
  label,
  value,
  strong,
  className,
}: {
  label: string;
  value: string;
  strong?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-wrap items-baseline justify-between gap-x-3", className)}>
      <dt className={strong ? "font-medium" : "text-muted-foreground"}>{label}</dt>
      <dd className={cn("ml-auto text-right wrap-anywhere", strong ? "font-semibold" : "font-medium")}>{value}</dd>
    </div>
  );
}
