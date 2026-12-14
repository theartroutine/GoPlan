"use client";

import { Check, ChevronRight } from "lucide-react";
import { useState } from "react";

import type { MoneySegment, TransferLine, ViewerMoney } from "@/features/trips/domain/expense-overview";
import { getExpenseErrorMessage } from "@/features/trips/domain/expenses-errors";
import type { ExpenseDashboardMoneySummary } from "@/features/trips/domain/expenses-money";
import type { SettlementTransfer } from "@/features/trips/domain/expenses-types";
import {
  confirmSettlementTransferReceived,
  markSettlementTransferSent,
} from "@/features/trips/infrastructure/expenses-api";
import { TransferActionDialog } from "@/features/trips/presentation/settlement-panel";
import { useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { cn } from "@/shared/lib/utils";
import { UserAvatar } from "@/shared/ui/user-avatar";

type Props = {
  money: ViewerMoney;
  /** The arithmetic behind the headline, folded away until asked for. */
  balance: ExpenseDashboardMoneySummary["balance"];
  finalized: boolean;
  tripId: string;
  /** The dashboard is reloading, so transfer actions wait for fresh state. */
  refreshing: boolean;
  onChanged: () => void | Promise<void>;
};

const SEGMENT_COLORS: Record<MoneySegment["key"], string> = {
  done: "bg-emerald-700 dark:bg-emerald-500",
  sent: "bg-foreground",
  open: "bg-border",
};

/** The viewer's money in one card: the figure that matters, then each person to settle with. */
export function ExpenseYourMoney({ money, balance, finalized, tripId, refreshing, onChanged }: Props) {
  const checkWriteAccess = useTripWriteAccessCheck();
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});

  async function act(transfer: SettlementTransfer, action: "sent" | "received") {
    if (pending.has(transfer.id)) return;
    setPending((current) => new Set(current).add(transfer.id));
    setErrors((current) => ({ ...current, [transfer.id]: "" }));
    try {
      if (action === "sent") await markSettlementTransferSent(tripId, transfer.id);
      else await confirmSettlementTransferReceived(tripId, transfer.id);
      await onChanged();
    } catch (err) {
      checkWriteAccess(err);
      setErrors((current) => ({
        ...current,
        [transfer.id]: getExpenseErrorMessage(err, "Could not update the transfer. Try again later."),
      }));
      // Concurrent changes (a reopened settlement, a role change) need the server's state.
      await onChanged();
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(transfer.id);
        return next;
      });
    }
  }

  const total = money.segments.reduce((sum, segment) => sum + segment.weight, 0);
  const received = [...money.mine, ...money.others].filter((line) => line.status === "Received").length;
  const count = money.mine.length + money.others.length;

  return (
    <section aria-labelledby="your-money" className="min-w-0 rounded-xl border border-border bg-card p-5">
      <h2 id="your-money" className="text-[0.9375rem] font-medium">{money.label}</h2>
      <p
        className={cn(
          "mt-1 text-[2rem] leading-tight font-semibold tracking-tight tabular-nums wrap-anywhere sm:text-[2.5rem]",
          money.tone === "in" && finalized && "text-emerald-800 dark:text-emerald-400",
        )}
      >
        {money.value}
      </p>

      {total > 0 && (
        <>
          <div aria-hidden="true" className="mt-4 flex h-3 gap-[3px]">
            {money.segments.map((segment) => (
              <span
                key={segment.key}
                className={cn("min-w-1.5 rounded-[3px]", SEGMENT_COLORS[segment.key])}
                style={{ flexGrow: segment.weight }}
              />
            ))}
          </div>
          <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
            {money.segments.map((segment) => (
              <li key={segment.key} className="flex items-center gap-1.5">
                <span aria-hidden="true" className={cn("size-2.5 rounded-[3px]", SEGMENT_COLORS[segment.key])} />
                <span><span className="font-semibold">{segment.amount}</span> {segment.label}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {finalized && (
        <div role="region" aria-label="Settlement transfer list" className="mt-4">
          {count === 0 ? (
            <p className="border-t border-border pt-4 text-[0.9375rem]">No transfers needed. Everyone is even.</p>
          ) : (
            <>
              <h3 className="flex items-baseline justify-between gap-3 border-t border-border pt-4 text-[0.9375rem] font-medium">
                Transfers
                <span className="tabular-nums">{received} of {count} received</span>
              </h3>
              {money.mine.length > 0 && (
                <ul>
                  {money.mine.map((line) => (
                    <MyTransfer
                      key={line.transfer.id}
                      line={line}
                      disabled={pending.has(line.transfer.id) || refreshing}
                      error={errors[line.transfer.id]}
                      onConfirm={(action) => void act(line.transfer, action)}
                    />
                  ))}
                </ul>
              )}
              {money.others.length > 0 && (
                <div className="mt-2 border-t border-border pt-4">
                  <h3 className="text-[0.9375rem] font-medium">Between others</h3>
                  <ul className="mt-1">
                    {money.others.map((line) => (
                      <li key={line.transfer.id} className="flex min-w-0 items-baseline gap-3 py-2 text-[0.9375rem]">
                        <span className="min-w-0 flex-1 wrap-anywhere">
                          {line.transfer.payer.display_name}
                          <span aria-label=" pays "> → </span>
                          {line.transfer.recipient.display_name}
                        </span>
                        <span className="font-semibold tabular-nums">{line.amount}</span>
                        <Status status={line.status} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {balance && (
        <details className="group mt-4 border-t border-border pt-3 text-[0.9375rem]">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 font-medium sm:min-h-9 [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden="true" className="size-4 transition-transform group-open:rotate-90" />
            How this is calculated
          </summary>
          <dl className="mt-1 grid gap-y-1.5 tabular-nums">
            <Row label="You paid minus your share" value={balance.personal} />
            <Row label={finalized ? "Group money you held" : "Group money you hold"} value={balance.held} />
            <Row label={balance.netLabel} value={balance.net} strong />
          </dl>
        </details>
      )}
    </section>
  );
}

function MyTransfer({
  line,
  disabled,
  error,
  onConfirm,
}: {
  line: TransferLine;
  disabled: boolean;
  error?: string;
  onConfirm: (action: "sent" | "received") => void;
}) {
  const { counterparty: person, action } = line;
  if (!person) return null;
  const incoming = line.transfer.payer.id === person.id;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-border py-3 first:border-t-0">
      <UserAvatar user={{ ...person, avatar_url: null }} size="sm" />
      <p className="min-w-0 flex-1 basis-32 text-[0.9375rem] wrap-anywhere">
        <span className="font-semibold">{incoming ? person.display_name : `To ${person.display_name}`}</span>{" "}
        <span className="tabular-nums">{line.amount}</span>
      </p>
      <Status status={line.status} />
      {action && (
        <div className="w-full sm:w-auto">
          <TransferActionDialog
            action={action}
            disabled={disabled}
            transfer={line.transfer}
            context={line.amount}
            onConfirm={() => onConfirm(action)}
          />
        </div>
      )}
      {error && <p role="alert" className="w-full text-sm font-medium text-destructive">{error}</p>}
    </li>
  );
}

function Status({ status }: { status: TransferLine["status"] }) {
  const received = status === "Received";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-[0.9375rem] font-medium",
        received && "text-emerald-800 dark:text-emerald-400",
      )}
    >
      {received && <Check aria-hidden="true" className="size-4" />}
      {status}
    </span>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4">
      <dt className={strong ? "font-semibold" : undefined}>{label}</dt>
      <dd className={cn("ml-auto text-right wrap-anywhere", strong ? "font-semibold" : "font-medium")}>{value}</dd>
    </div>
  );
}
