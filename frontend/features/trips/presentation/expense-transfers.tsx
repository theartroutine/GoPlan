"use client";

import { Check } from "lucide-react";
import { memo, useCallback, useMemo, useRef, useState } from "react";

import type { TransferLine } from "@/features/trips/domain/expense-overview";
import { getExpenseErrorMessage } from "@/features/trips/domain/expenses-errors";
import type { SettlementTransfer } from "@/features/trips/domain/expenses-types";
import {
  confirmSettlementTransferReceived,
  markSettlementTransferSent,
} from "@/features/trips/infrastructure/expenses-api";
import { TransferActionDialog } from "@/features/trips/presentation/settlement-panel";
import { useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { cn } from "@/shared/lib/utils";

type Props = {
  /** The viewer's transfers, actionable ones first. */
  mine: TransferLine[];
  others: TransferLine[];
  tripId: string;
  /** The dashboard is reloading, so transfer actions wait for fresh state. */
  refreshing: boolean;
  onChanged: () => void | Promise<void>;
};

/** Columns shared by the header and every row, so amounts line up whatever the names.
 * Five columns need the full content width, so narrower screens keep the stacked rows. */
const COLUMNS = "@3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_9rem_7.5rem]";
const COLUMNS_WITH_ACTION = "@3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_9rem_7.5rem_8.5rem]";

const YOU = "You";

type ConfirmTransfer = (
  transfer: SettlementTransfer,
  action: "sent" | "received",
  checkWriteAccess: (error: unknown) => void,
) => void;

/** Every settlement transfer in one table: the viewer's rows first, with the action on the row. */
export function ExpenseTransfers({ mine, others, tripId, refreshing, onChanged }: Props) {
  // Lock immediately, even if a dashboard update removes and reinserts the row.
  const inFlight = useRef(new Set<string>());
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});

  const act = useCallback<ConfirmTransfer>(async (transfer, action, checkWriteAccess) => {
    if (inFlight.current.has(transfer.id)) return;
    inFlight.current.add(transfer.id);
    setPending(new Set(inFlight.current));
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
      inFlight.current.delete(transfer.id);
      setPending(new Set(inFlight.current));
    }
  }, [onChanged, tripId]);

  const lines = useMemo(() => [...mine, ...others], [mine, others]);
  const nameOf = useMemo(
    () => personNamer(lines.flatMap(({ transfer }) => [transfer.payer, transfer.recipient])),
    [lines],
  );
  const received = lines.filter((line) => line.status === "Received").length;
  const columns = mine.some((line) => line.action) ? COLUMNS_WITH_ACTION : COLUMNS;

  return (
    <section
      aria-label="Settlement transfer list"
      className="min-w-0 overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="flex items-baseline justify-between gap-3 px-5 pt-5 pb-3 sm:px-6">
        <h2 className="text-[1.0625rem] font-semibold">Transfers</h2>
        {lines.length > 0 && <p className="text-[0.9375rem] tabular-nums">{received} of {lines.length} received</p>}
      </div>

      {lines.length === 0 ? (
        <p className="px-5 pb-5 text-[0.9375rem] sm:px-6">No transfers needed. Everyone is even.</p>
      ) : (
        <div className="px-5 pb-1.5 sm:px-6">
          {/* Column labels stay light; a firm rule separates them from the lines below. */}
          <div
            aria-hidden="true"
            className={cn(
              "hidden gap-x-4 border-b-[1.5px] border-foreground pb-2 text-[0.8125rem] font-medium text-foreground/75 @3xl:grid",
              columns,
            )}
          >
            <span>From</span>
            <span>To</span>
            <span className="text-right">Amount</span>
            <span className="text-right">Status</span>
          </div>
          <ul className="divide-y divide-border border-t-[1.5px] border-foreground @3xl:border-t-0">
            {lines.map((line) => (
              <TransferRow
                key={line.transfer.id}
                line={line}
                columns={columns}
                nameOf={nameOf}
                disabled={pending.has(line.transfer.id) || refreshing}
                // A lost response can still succeed; drop the error once the action is gone.
                error={line.action ? errors[line.transfer.id] : undefined}
                onConfirm={act}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

const TransferRow = memo(function TransferRow({
  line,
  columns,
  nameOf,
  disabled,
  error,
  onConfirm,
}: {
  line: TransferLine;
  columns: string;
  nameOf: (person: Person) => string;
  disabled: boolean;
  error?: string;
  onConfirm: ConfirmTransfer;
}) {
  const checkWriteAccess = useTripWriteAccessCheck();
  const { transfer, counterparty, action } = line;
  const mine = counterparty !== null;
  const id = `transfer-${transfer.id}`;
  const payer = mine && transfer.payer.id !== counterparty.id ? YOU : nameOf(transfer.payer);
  const recipient = mine && transfer.recipient.id !== counterparty.id ? YOU : nameOf(transfer.recipient);

  return (
    <li
      className={cn(
        "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 py-3.5 text-[0.9375rem]",
        columns,
      )}
    >
      <span id={`${id}-who`} className="flex min-w-0 flex-wrap gap-x-1.5 font-medium @3xl:contents">
        <span className={cn("min-w-0 wrap-anywhere", payer === YOU && "font-semibold")}>{payer}</span>
        <span aria-hidden="true" className="@3xl:hidden">→</span>
        <span className="sr-only"> to </span>
        <span className={cn("min-w-0 wrap-anywhere", recipient === YOU && "font-semibold")}>{recipient}</span>
      </span>
      <span id={`${id}-amount`} className="text-right font-semibold tabular-nums wrap-anywhere">{line.amount}</span>
      <span className="col-start-2 justify-self-end @3xl:col-start-auto">
        <Status status={line.status} />
      </span>
      {action && (
        <div className="col-span-2 sm:col-span-1 sm:col-start-2 sm:justify-self-end @3xl:col-start-auto">
          <TransferActionDialog
            action={action}
            disabled={disabled}
            transfer={transfer}
            context={line.amount}
            describedBy={`${id}-who ${id}-amount`}
            nameOf={nameOf}
            onConfirm={() => onConfirm(transfer, action, checkWriteAccess)}
          />
        </div>
      )}
      {error && <p role="alert" className="col-span-full text-sm font-medium text-destructive">{error}</p>}
    </li>
  );
});

type Person = SettlementTransfer["payer"];

/** Names are not unique; when two people share one, their tags tell them apart. */
function personNamer(people: Person[]): (person: Person) => string {
  const byId = new Map(people.map((person) => [person.id, person.display_name]));
  const nameCounts = new Map<string, number>();
  for (const name of byId.values()) {
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  return (person) =>
    person.identify_tag && (nameCounts.get(person.display_name) ?? 0) > 1
      ? `${person.display_name} ${person.identify_tag}`
      : person.display_name;
}

function Status({ status }: { status: TransferLine["status"] }) {
  const received = status === "Received";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 font-medium",
        received && "text-success",
      )}
    >
      {received && <Check aria-hidden="true" className="size-4" />}
      {status}
    </span>
  );
}
