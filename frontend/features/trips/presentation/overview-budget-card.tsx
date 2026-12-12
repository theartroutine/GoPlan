"use client";

import Link from "next/link";
import { type CSSProperties, useEffect } from "react";
import { ArrowUpRight, Wallet } from "lucide-react";

import { compareTripBudget } from "@/features/trips/domain/expenses-money";
import { useExpensesData } from "@/features/trips/presentation/trip-tab-data";
import { useTripContext } from "@/features/trips/presentation/trip-context";
import { Button } from "@/shared/ui/button";

type Props = {
  canEdit: boolean;
  tripId: string;
  memberCount: number;
};

const budgetCardBackgroundStyle = {
  backgroundColor: "rgb(248 250 252)",
  backgroundImage:
    "linear-gradient(135deg, rgba(255,255,255,0.92), rgba(248,250,252,0.8)), url('/images/trip-overview/overview-budget-card.webp')",
  backgroundPosition: "center",
  backgroundSize: "cover",
} satisfies CSSProperties;

export function OverviewBudgetCard({ canEdit, tripId, memberCount }: Props) {
  const { syncBudget } = useTripContext();
  const { data, loading, preview, error, reload } = useExpensesData();
  const checking = loading || preview;
  const comparison = !checking && !error && data ? compareTripBudget(data, memberCount) : null;
  const budget = comparison?.budget;
  const over = budget?.status === "Over budget";

  useEffect(() => {
    if (!checking && !error && data) syncBudget(data.budget_estimate, data.currency_code);
  }, [checking, data, error, syncBudget]);

  return (
    <section aria-label="Trip budget" className="relative h-full overflow-hidden rounded-[inherit] bg-card">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 dark:opacity-10" style={budgetCardBackgroundStyle} />
      <div className="relative space-y-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-x-3">
          <div aria-hidden="true" className="flex size-10 items-center justify-center rounded-full bg-slate-800 text-white shadow-sm ring-2 ring-white/70">
            <Wallet className="size-5" />
          </div>
          <h2 className="mr-auto text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
            Estimated budget
          </h2>
          {comparison && canEdit && data?.permissions.can_manage_expenses && (
            <Link href={`/trips/${tripId}/edit`} prefetch={false}
              className="inline-flex min-h-11 items-center text-xs font-semibold underline underline-offset-4">
              {budget ? "Edit budget" : "Set a budget"}
            </Link>
          )}
        </div>
        <div aria-live="polite" aria-atomic="true" className="space-y-3 tabular-nums">
          {checking ? (
            <p className="text-sm text-muted-foreground">Checking spending…</p>
          ) : !comparison ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm">Couldn’t load spending.</p>
              <Button variant="outline" className="min-h-11" onClick={() => void reload()}>Retry spending</Button>
            </div>
          ) : (
            <>
              <div className="space-y-1">
                {budget ? (
                  <>
                    <p className="wrap-anywhere text-2xl font-extrabold leading-tight tracking-tight">
                      {budget.total}{" "}
                      <span className="text-sm font-semibold text-muted-foreground">{data?.currency_code}</span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {budget.perPerson ? `~${budget.perPerson} per person` : "Add members to split per person."}
                    </p>
                  </>
                ) : <p className="text-lg font-semibold italic text-muted-foreground">Not set yet</p>}
              </div>
              {budget?.percent != null && (
                <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                  <div className={`h-full rounded-full ${over ? "bg-rose-600" : "bg-emerald-600"}`} style={{ width: `${budget.percent}%` }} />
                </div>
              )}
              <dl className="grid grid-cols-2 gap-3 wrap-anywhere text-sm font-semibold">
                <div>
                  <dt className="text-xs font-normal text-muted-foreground">
                    Spent{!budget && ` (${data?.currency_code})`}
                  </dt>
                  <dd>{comparison.spent}</dd>
                </div>
                {budget && (
                  <div className={over ? "text-rose-700 dark:text-rose-300" : ""}>
                    <dt className="text-xs font-normal">{budget.status}</dt>
                    <dd>{budget.difference}</dd>
                  </div>
                )}
              </dl>
              {comparison.empty && <p className="text-xs text-muted-foreground">No expenses yet.</p>}
            </>
          )}
        </div>
        <Link href={`/trips/${tripId}/expenses`} prefetch={false}
          className="inline-flex min-h-11 items-center gap-1 text-sm font-medium underline-offset-4 hover:underline">
          Review expenses <ArrowUpRight aria-hidden="true" className="size-4" />
        </Link>
      </div>
    </section>
  );
}
