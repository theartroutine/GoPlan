"use client";

import Link from "next/link";
import { useEffect, useId } from "react";

import { compareTripBudget } from "@/features/trips/domain/expenses-money";
import { amountWidth } from "@/features/trips/presentation/expense-spend-card";
import { useExpensesData } from "@/features/trips/presentation/trip-tab-data";
import { useTripContext } from "@/features/trips/presentation/trip-context";
import { Button } from "@/shared/ui/button";

type Props = {
  canEdit: boolean;
  tripId: string;
  memberCount: number;
};

function BudgetDial({ percent, over, valueText }: {
  percent: number;
  over: boolean;
  valueText: string;
}) {
  const mask = useId();
  // The dial is capped. The money rows retain the exact overage.
  const amount = over ? ">100" : percent > 0 && percent < 1 ? "<1" : Math.floor(percent);
  return (
    <div
      role="meter"
      aria-label="Budget used"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={valueText}
      className="relative grid size-[4.5rem] shrink-0 place-items-center @min-[21rem]/budget:size-[5.625rem] @min-[25rem]/budget:size-[6.75rem]"
    >
      <svg aria-hidden className="absolute inset-0 size-full -rotate-90" viewBox="0 0 108 108" fill="none">
        <mask id={mask}>
          <circle cx="54" cy="54" r="46" stroke="white" strokeWidth="14" pathLength="100" strokeDasharray="1.45 .55" />
        </mask>
        <g mask={`url(#${mask})`} strokeWidth="12">
          <circle cx="54" cy="54" r="46" stroke="currentColor" opacity=".15" />
          <circle cx="54" cy="54" r="46" stroke="currentColor" pathLength="100" strokeDasharray="100"
            strokeDashoffset={100 - percent}
            className={`motion-safe:transition-[stroke-dashoffset] motion-safe:duration-200 ${over ? "text-destructive" : ""}`} />
        </g>
      </svg>
      <span aria-hidden className="text-sm font-semibold tracking-tight @min-[21rem]/budget:text-lg">{amount}%</span>
    </div>
  );
}

export function OverviewBudgetCard({ canEdit, tripId, memberCount }: Props) {
  const { syncBudget } = useTripContext();
  const { data, loading, preview, error, reload, retryAt } = useExpensesData();
  const checking = loading || preview;
  const comparison = !checking && !error && data ? compareTripBudget(data, memberCount) : null;
  const budget = comparison?.budget;
  const over = budget?.status === "Over budget";

  useEffect(() => {
    if (!checking && !error && data) syncBudget(data.budget_estimate, data.currency_code);
  }, [checking, data, error, syncBudget]);

  return (
    <section aria-label="Trip budget" className="@container/budget min-w-0 space-y-2">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          Budget
        </h2>
        {comparison && canEdit && data?.permissions.can_manage_expenses && (
          <Link
            href={`/trips/${tripId}/edit`}
            prefetch={false}
            className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
          >
            {budget ? "Edit budget" : "Set a budget"}
          </Link>
        )}
      </div>
      <div aria-live="polite" aria-atomic="true" className="space-y-3 wrap-anywhere text-sm tabular-nums">
        {retryAt ? (
          <p className="text-muted-foreground">{error}</p>
        ) : checking ? (
          <p className="min-h-18 text-muted-foreground">Checking spending…</p>
        ) : !comparison ? (
          <div className="flex flex-wrap items-center gap-2">
            <p>Couldn’t load spending.</p>
            <Button variant="outline" className="min-h-11" onClick={() => void reload()}>Retry spending</Button>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-3 @min-[21rem]/budget:gap-5 @min-[26rem]/budget:gap-7">
            {budget?.percent != null && (
              <div className="hidden @min-[16rem]/budget:block">
                <BudgetDial percent={budget.percent} over={over} valueText={`${comparison.spent} spent of ${budget.total}`} />
              </div>
            )}
            <div className="min-w-0 flex-1">
              {budget ? (
                <>
                  <p
                    className="text-[length:min(1.5rem,calc(100cqi/var(--amount-ems)))] leading-tight font-semibold tracking-tight"
                    style={amountWidth(budget.total)}
                  >
                    {budget.total}{" "}
                    {data?.currency_code !== "VND" && (
                      <span className="text-[0.8125rem] font-medium text-muted-foreground">{data?.currency_code}</span>
                    )}
                  </p>
                  <p className="mt-0.5 text-[0.8125rem] text-muted-foreground">
                    {budget.perPerson ? `~${budget.perPerson} per person` : "Add members to split per person."}
                  </p>
                </>
              ) : <p className="text-muted-foreground">Not set yet</p>}
              <dl className="mt-3 space-y-1">
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <dt className="text-muted-foreground">Spent{!budget && ` (${data?.currency_code})`}</dt>
                  <dd className="ml-auto text-right font-medium">{comparison.spent}</dd>
                </div>
                {budget && (
                  <div className={`flex flex-wrap items-baseline gap-x-3 ${over ? "text-destructive" : ""}`}>
                    <dt>{budget.status}</dt>
                    <dd className="ml-auto text-right font-semibold">{budget.difference}</dd>
                  </div>
                )}
              </dl>
              {comparison.empty && !budget && <p className="text-[0.8125rem] text-muted-foreground">No expenses yet.</p>}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
