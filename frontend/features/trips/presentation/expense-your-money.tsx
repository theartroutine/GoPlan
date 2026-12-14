"use client";

import type { MoneySegment, ViewerMoney } from "@/features/trips/domain/expense-overview";
import type { ExpenseDashboardMoneySummary } from "@/features/trips/domain/expenses-money";
import { STAT_CARD, STAT_VALUE } from "@/features/trips/presentation/expense-spend-card";
import { cn } from "@/shared/lib/utils";

const SEGMENT_COLORS: Record<MoneySegment["key"], string> = {
  done: "bg-emerald-700 dark:bg-emerald-500",
  sent: "bg-foreground",
  open: "bg-border",
};

/**
 * The viewer's position, built like the Spent card beside it: label, figure, bar, one line.
 * The transfers that settle it live in their own full-width list.
 */
export function ExpenseYourMoney({
  money,
  balance,
  finalized,
}: {
  money: ViewerMoney;
  balance: ExpenseDashboardMoneySummary["balance"];
  finalized: boolean;
}) {
  const total = money.segments.reduce((sum, segment) => sum + segment.weight, 0);
  // Holding group money is the one case where the headline is not just "paid minus share".
  const held = balance && /[1-9]/.test(balance.held) ? balance : null;

  return (
    <section aria-labelledby="your-money" className={STAT_CARD}>
      <h2 id="your-money" className="text-[0.9375rem] font-semibold">{money.label}</h2>
      <p className={cn(STAT_VALUE, money.tone === "in" && finalized && "text-emerald-800 dark:text-emerald-400")}>
        {money.value}
      </p>

      {total > 0 && (
        <>
          <div aria-hidden="true" className="mt-5 flex h-2.5 gap-[3px]">
            {money.segments.map((segment) => (
              <span
                key={segment.key}
                className={cn("min-w-1.5 rounded-full", SEGMENT_COLORS[segment.key])}
                style={{ flexGrow: segment.weight }}
              />
            ))}
          </div>
          <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[0.9375rem] tabular-nums">
            {money.segments.map((segment) => (
              <li key={segment.key} className="flex items-center gap-1.5">
                <span aria-hidden="true" className={cn("size-2.5 rounded-[3px]", SEGMENT_COLORS[segment.key])} />
                <span><span className="font-semibold">{segment.amount}</span> {segment.label}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {held && (
        <dl className="mt-4 grid gap-y-1.5 border-t border-border pt-3 text-[0.9375rem] tabular-nums">
          <Row label="You paid minus your share" value={held.personal} />
          <Row label={finalized ? "Group money you held" : "Group money you hold"} value={held.held} />
        </dl>
      )}

      {/* An estimate and a settled amount are different things; say which this is. */}
      {!finalized && balance && <p className="mt-auto pt-4 text-[0.9375rem]">Estimate until the group settles up.</p>}
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4">
      <dt>{label}</dt>
      <dd className="ml-auto text-right font-semibold wrap-anywhere">{value}</dd>
    </div>
  );
}
