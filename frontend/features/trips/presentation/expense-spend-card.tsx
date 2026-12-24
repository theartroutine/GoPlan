"use client";

import { CheckCircle2 } from "lucide-react";
import Link from "next/link";
import type { CSSProperties } from "react";

import type { SettleStep, SpendSummary } from "@/features/trips/domain/expense-overview";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";

/** Shared frame for the two headline cards, so both read on the same lines. */
export const STAT_CARD = "@container flex min-w-0 flex-col rounded-xl border border-border bg-card p-5 sm:p-6";
// With enlarged text, an amount gives up only the size it needs to stay in one piece.
export const STAT_VALUE =
  "mt-1 text-[length:min(2rem,calc(100cqi/var(--amount-ems)))] leading-tight font-semibold tracking-tight tabular-nums wrap-anywhere sm:text-[length:min(2.5rem,calc(100cqi/var(--amount-ems)))]";

/** Upper bound of an amount's width in ems. Separators are half as wide as Be Vietnam Pro digits. */
export function amountWidth(value: string) {
  const ems = [...value].reduce((sum, char) => sum + (/[\s.,]/.test(char) ? 0.31 : /\d/.test(char) ? 0.67 : 0.75), 0);
  return { "--amount-ems": ems.toFixed(2) } as CSSProperties;
}

/** What the group spent, measured against its budget. */
export function ExpenseSpendCard({
  summary,
  budgetHref,
  freshness = "current",
}: {
  summary: SpendSummary;
  /** Where the captain can set the budget, or null when they cannot. */
  budgetHref: string | null;
  /** "stale" keeps the last loaded amounts visible but marks them unverified. */
  freshness?: "current" | "updating" | "stale";
}) {
  const { budget } = summary;
  const stale = freshness === "stale";

  return (
    <section aria-label="Expense summary" aria-busy={freshness === "updating"} className={STAT_CARD}>
      {freshness !== "current" && (
        <p role="status" className={cn("mb-3 text-sm font-medium", stale && "text-destructive")}>
          {stale ? "These amounts may be out of date." : "Updating amounts…"}
        </p>
      )}
      <div className={cn("min-w-0", stale && "opacity-60")}>
        <h2 className="text-[0.9375rem] font-semibold">Spent</h2>
        <p className={STAT_VALUE} style={amountWidth(summary.spent)}>{summary.spent}</p>
        {budget ? (
          <>
            {budget.percent != null && (
              <div
                role="meter"
                aria-label="Budget used"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={budget.percent}
                aria-valuetext={`${summary.spent} spent of ${budget.total}`}
                className="mt-5 h-2.5 overflow-hidden rounded-full bg-secondary"
              >
                <div
                  className={cn("h-full rounded-full", budget.over ? "bg-destructive" : "bg-foreground")}
                  style={{ width: `${budget.percent}%` }}
                />
              </div>
            )}
            <p className="mt-2.5 flex flex-wrap justify-between gap-x-4 text-[0.9375rem] tabular-nums">
              <span>of <span className="font-semibold">{budget.total}</span> budget</span>
              <span className={cn("font-semibold", budget.over && "text-destructive")}>
                {budget.difference} {budget.over ? "over" : "left"}
              </span>
            </p>
          </>
        ) : budgetHref && (
          <Link
            href={budgetHref}
            prefetch={false}
            className="mt-3 inline-flex min-h-11 items-center text-[0.9375rem] font-medium underline underline-offset-4 sm:min-h-9 any-pointer-coarse:min-h-11"
          >
            Set a budget
          </Link>
        )}
      </div>
    </section>
  );
}

/** Foot of the ledger: the total, money still off, and the captain's settle step. */
export function ExpenseLedgerFooter({
  summary,
  step,
  busy,
  onShowMissing,
  onFinalize,
}: {
  summary: SpendSummary;
  step: SettleStep | null;
  busy: boolean;
  onShowMissing: () => void;
  onFinalize: () => void;
}) {
  return (
    <div className="mx-5 border-t-[1.5px] border-foreground sm:mx-6">
      <p className="flex flex-wrap items-baseline justify-between gap-x-4 py-4 text-base font-semibold tabular-nums">
        <span>Total</span>
        <span className="ml-auto text-right wrap-anywhere">{summary.spent}</span>
      </p>
      {(summary.missing || summary.surplus || step) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-border py-4 text-[0.9375rem]">
          <p className="min-w-0 flex-1 basis-48 tabular-nums">
            {step?.kind === "finalize" ? (
              <>
                Everything is paid in
                {summary.surplus && (
                  <>
                    {" · "}
                    <span className="font-semibold text-warning">{summary.surplus} collected extra</span>
                  </>
                )}
                . Ready to settle up.
              </>
            ) : (
              <>
                {summary.missing && <span className="font-semibold text-warning">{summary.missing} still to collect</span>}
                {summary.missing && summary.surplus && " · "}
                {summary.surplus && <span className="font-semibold text-warning">{summary.surplus} collected extra</span>}
              </>
            )}
          </p>
          {step?.kind === "collect" && (
            <Button type="button" variant="outline" className="min-h-11 w-full sm:min-h-9 sm:w-auto any-pointer-coarse:min-h-11 max-w-full max-[20rem]:h-auto max-[20rem]:whitespace-normal" onClick={onShowMissing}>
              Show unpaid
            </Button>
          )}
          {step?.kind === "finalize" && (
            <Button type="button" className="min-h-11 w-full sm:min-h-9 sm:w-auto any-pointer-coarse:min-h-11 max-w-full max-[20rem]:h-auto max-[20rem]:whitespace-normal" disabled={busy} onClick={onFinalize}>
              <CheckCircle2 className="size-4" />
              Finalize settlement
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
