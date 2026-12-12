"use client";

import type { ExpenseDashboardResponse } from "@/features/trips/domain/expenses-types";
import { summarizeExpenseDashboard } from "@/features/trips/domain/expenses-money";
import { cn } from "@/shared/lib/utils";

type ExpenseSummaryStripProps = {
  dashboard: ExpenseDashboardResponse;
  currentUserId: string | null;
};

export function ExpenseSummaryStrip({ dashboard, currentUserId }: ExpenseSummaryStripProps) {
  const s = summarizeExpenseDashboard(dashboard, currentUserId);
  const { balance } = s;
  const finalized = dashboard.settlement?.status === "FINALIZED";

  const stats = [
    { label: "Total expenses", value: s.formattedTotal },
    { label: "Collected", value: s.formattedPaid },
    { label: "Missing", value: s.formattedMissing },
    { label: "Overfunded", value: s.formattedSurplus },
  ] as const;

  return (
    <section className="rounded-lg border border-border bg-card p-4" aria-label="Expense summary">
      <div className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-4 md:grid-cols-4">
        {stats.map((stat, i) => (
          <div
            key={stat.label}
            className={cn(
              "min-w-0 border-border pl-3",
              i > 0 && "border-l",
            )}
          >
            <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
              {stat.label}
            </p>
            <p className="mt-1 wrap-anywhere text-sm font-semibold tabular-nums tracking-tight text-foreground">
              {stat.value}
            </p>
          </div>
        ))}
      </div>

      {balance ? (
        <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-border pt-3 text-xs tabular-nums md:grid-cols-3">
          <div className="min-w-0 pl-3">
            <dt className="text-muted-foreground">Paid vs. your share</dt>
            <dd className="mt-1 wrap-anywhere text-sm font-semibold">{balance.personal}</dd>
          </div>
          <div className="min-w-0 pl-3">
            <dt className="text-muted-foreground">
              {finalized ? "Group funds you held" : "Group funds held"}
            </dt>
            <dd className="mt-1 wrap-anywhere text-sm font-semibold">{balance.held}</dd>
          </div>
          <div className="col-span-2 min-w-0 pl-3 md:col-span-1">
            <dt className="text-muted-foreground">{balance.netLabel}</dt>
            <dd className="mt-1 wrap-anywhere text-sm font-semibold">{balance.net}</dd>
            {balance.progress.map((status) => (
              <dd key={status} className="mt-1 wrap-anywhere text-muted-foreground">
                {status}
              </dd>
            ))}
          </div>
        </dl>
      ) : dashboard.expenses.length > 0 ? (
        <p className="mt-4 pl-3 text-xs text-muted-foreground">
          Balance unavailable
        </p>
      ) : null}

      <div className="mt-4 border-t border-border pt-3">
        <div className="flex items-center justify-between gap-4">
          <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
            Collection progress
          </p>
          <div className="flex items-center gap-3">
            <span className="hidden text-[11px] tabular-nums text-muted-foreground sm:block">
              {s.formattedPaid} / {s.formattedTotal}
            </span>
            <span className="text-[11px] font-semibold tabular-nums text-foreground">
              {Math.round(s.fundingPercent)}%
            </span>
          </div>
        </div>
        <div className="mt-2 h-[3px] overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-foreground/50 transition-[width] duration-700 ease-out"
            style={{
              width: `${s.fundingPercent}%`,
              minWidth: s.fundingPercent > 0 ? "3px" : undefined,
            }}
          />
        </div>
      </div>
    </section>
  );
}
