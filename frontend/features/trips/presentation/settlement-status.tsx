"use client";

import { CheckCircle2, LockKeyhole, RotateCcw } from "lucide-react";
import { useId } from "react";

import type { SettlementReadiness } from "@/features/trips/domain/expenses-money";
import { Button } from "@/shared/ui/button";

type Props = {
  /** Captain who can still change expenses on an open trip. */
  canManage: boolean;
  finalized: boolean;
  finalizedAt: string | null;
  /** Trip time zone, so the finalized date matches the trip's local calendar. */
  timeZone?: string;
  transfersStarted: boolean;
  transferCount: number;
  terminalStatus: "COMPLETED" | "CANCELLED" | null;
  readiness: SettlementReadiness;
  /** Without expenses there is nothing to finalize, so the action stays hidden. */
  hasExpenses: boolean;
  busy: boolean;
  onFinalize: () => void;
  onReopen: () => void;
};

/** States whether the group's money is settled and what the next settlement step is. */
export function SettlementStatus({
  canManage,
  finalized,
  finalizedAt,
  timeZone,
  transfersStarted,
  transferCount,
  terminalStatus,
  readiness,
  hasExpenses,
  busy,
  onFinalize,
  onReopen,
}: Props) {
  const reasonId = useId();
  const date = finalizedAt ? formatDate(finalizedAt, timeZone) : null;

  let title: string;
  let detail: string;
  if (terminalStatus) {
    title = terminalStatus === "CANCELLED" ? "Trip cancelled. Expenses are locked." : "Trip completed. Expenses are locked.";
    detail = !finalized
      ? "No settlement was finalized for this trip."
      : transferCount
        ? "Members can still confirm the transfers below."
        : "No transfers needed.";
  } else if (finalized) {
    title = "Settlement finalized. Expenses are locked.";
    const transfers = transferCount
      ? "Each payer marks a transfer as sent and each recipient confirms it."
      : "No transfers needed.";
    detail = transfersStarted
      ? "This settlement cannot be reopened because a transfer was marked sent or received."
      : canManage
        ? `${transfers} Reopen it to edit expenses or contributions. Transfers will be recalculated when you finalize again.`
        : transfers;
  } else {
    title = "Settlement not finalized";
    detail = canManage
      ? "Finalizing locks expenses and calculates who pays whom. GoPlan only records each transfer. It does not move money."
      : "The captain finalizes after every expense is fully paid in. Then you will see who pays whom.";
  }

  return (
    <section aria-label="Settlement status" className="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3">
      <div className="flex min-w-0 flex-1 basis-72 gap-2.5">
        {finalized || terminalStatus ? (
          <LockKeyhole aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        ) : (
          <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        )}
        <div className="min-w-0 text-sm">
          <p role="status" className="font-semibold">
            {title}
          </p>
          <p className="mt-0.5 text-muted-foreground">
            {finalized && date && `Finalized ${date}. `}
            {detail}
          </p>
          {canManage && !finalized && !terminalStatus && readiness.reason && (
            <p id={reasonId} className="mt-1 font-medium text-foreground">{readiness.reason}</p>
          )}
        </div>
      </div>
      {canManage && !terminalStatus && !finalized && hasExpenses && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 sm:min-h-9"
          disabled={busy || !readiness.canFinalize}
          aria-describedby={readiness.reason ? reasonId : undefined}
          onClick={onFinalize}
        >
          <CheckCircle2 className="size-4" />
          Finalize settlement
        </Button>
      )}
      {canManage && !terminalStatus && finalized && !transfersStarted && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 sm:min-h-9"
          disabled={busy}
          onClick={onReopen}
        >
          <RotateCcw className="size-4" />
          Reopen settlement
        </Button>
      )}
    </section>
  );
}

function formatDate(value: string, timeZone?: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const options = { day: "numeric", month: "short", year: "numeric" } as const;
  try {
    return `on ${date.toLocaleDateString("en-GB", { ...options, timeZone })}`;
  } catch {
    return `on ${date.toLocaleDateString("en-GB", options)}`;
  }
}
