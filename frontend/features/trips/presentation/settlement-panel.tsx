"use client";

import { ArrowRight, CheckCircle2, Clock3, Send } from "lucide-react";
import { useState } from "react";

import type {
  SettlementTransfer,
  TripSettlement,
} from "@/features/trips/domain/expenses-types";
import {
  formatExpenseMoney,
  getSettlementTransferRoleState,
} from "@/features/trips/domain/expenses-money";
import { getExpenseErrorMessage } from "@/features/trips/domain/expenses-errors";
import {
  confirmSettlementTransferReceived,
  markSettlementTransferSent,
} from "@/features/trips/infrastructure/expenses-api";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/shared/ui/alert-dialog";
import { useTripWriteAccessCheck } from "@/features/trips/presentation/trip-previews";
import { Button } from "@/shared/ui/button";

type SettlementPanelProps = {
  tripId: string;
  settlement: TripSettlement | null;
  refreshing?: boolean;
  currentUserId: string | null;
  currencyCode: string;
  onChanged: () => void | Promise<void>;
};

type PendingAction = "sent" | "received";

export function SettlementPanel({
  tripId,
  settlement,
  refreshing,
  currentUserId,
  currencyCode,
  onChanged,
}: SettlementPanelProps) {
  const checkWriteAccess = useTripWriteAccessCheck();
  const [pendingTransferIds, setPendingTransferIds] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (!settlement || settlement.status !== "FINALIZED" || settlement.transfers.length === 0) {
    return null;
  }

  async function handleTransferAction(transfer: SettlementTransfer, action: PendingAction) {
    if (pendingTransferIds.has(transfer.id)) return;

    setPendingTransferIds((current) => new Set(current).add(transfer.id));
    setErrors((current) => ({ ...current, [transfer.id]: "" }));

    try {
      if (action === "sent") {
        await markSettlementTransferSent(tripId, transfer.id);
      } else {
        await confirmSettlementTransferReceived(tripId, transfer.id);
      }

      await onChanged();
    } catch (err) {
      checkWriteAccess(err);
      setErrors((current) => ({
        ...current,
        [transfer.id]: getExpenseErrorMessage(
          err,
          "Could not update the transfer. Try again later.",
        ),
      }));
      // Refresh dashboard so the user sees the authoritative state when the
      // failure was caused by concurrent updates (e.g., transfer no longer
      // exists, settlement reopened, role changed).
      await onChanged();
    } finally {
      setPendingTransferIds((current) => {
        const next = new Set(current);
        next.delete(transfer.id);
        return next;
      });
    }
  }

  const received = settlement.transfers.filter((transfer) => transfer.recipient_confirmed_at).length;

  return (
    <section aria-label="Settlement transfer list" className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold">Transfers</h2>
        <p className="text-sm text-muted-foreground tabular-nums">
          {received} of {settlement.transfers.length} received
        </p>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        Send money outside GoPlan. The payer marks it sent, then the recipient confirms it arrived.
      </p>

      <ul className="mt-3 divide-y divide-border border-y border-border">
        {settlement.transfers.map((transfer) => {
          const roleState = currentUserId
            ? getSettlementTransferRoleState(transfer, currentUserId)
            : null;
          const canMarkSent = roleState?.canMarkSent ?? false;
          const canConfirmReceived = roleState?.canConfirmReceived ?? false;
          const isPending = pendingTransferIds.has(transfer.id);
          const transferGuidance = getTransferGuidance(transfer, roleState);
          const mine = roleState?.isPayer ? "You pay" : roleState?.isRecipient ? "You receive" : null;

          return (
            <li
              key={transfer.id}
              data-confirmed={Boolean(transfer.recipient_confirmed_at)}
              className="grid min-w-0 gap-x-4 gap-y-2 py-3 md:grid-cols-[minmax(0,1fr)_minmax(8rem,auto)_minmax(7rem,auto)_minmax(9rem,auto)] md:items-center"
            >
              <div className="min-w-0 text-sm">
                {mine && <p className="text-xs font-semibold text-foreground">{mine}</p>}
                <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 wrap-anywhere">
                  <TransferPerson label="Payer" name={transfer.payer.display_name} tag={transfer.payer.identify_tag} />
                  <ArrowRight aria-label="pays" className="size-3.5 shrink-0 text-muted-foreground" />
                  <TransferPerson label="Recipient" name={transfer.recipient.display_name} tag={transfer.recipient.identify_tag} />
                </p>
              </div>
              <p className="text-base font-semibold tabular-nums wrap-anywhere md:text-right">
                {formatExpenseMoney(transfer.amount, currencyCode)}
              </p>
              <TransferStatus transfer={transfer} />
              <div className="min-w-0 md:text-right">
                {canMarkSent ? (
                  <TransferActionDialog
                    action="sent"
                    disabled={isPending || !!refreshing}
                    transfer={transfer}
                    onConfirm={() => void handleTransferAction(transfer, "sent")}
                  />
                ) : canConfirmReceived ? (
                  <TransferActionDialog
                    action="received"
                    disabled={isPending || !!refreshing}
                    transfer={transfer}
                    onConfirm={() => void handleTransferAction(transfer, "received")}
                  />
                ) : (
                  <span className="text-xs text-muted-foreground">
                    {getWaitingLabel(transfer, roleState)}
                  </span>
                )}
              </div>

              {transferGuidance && (
                <p className="text-[0.8125rem] text-muted-foreground md:col-span-4">{transferGuidance}</p>
              )}

              {errors[transfer.id] && (
                <p role="alert" className="text-sm font-medium text-destructive md:col-span-4">
                  {errors[transfer.id]}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function getWaitingLabel(
  transfer: SettlementTransfer,
  roleState: ReturnType<typeof getSettlementTransferRoleState> | null,
): string {
  if (!roleState?.isPayer && !roleState?.isRecipient) return "Tracking";
  if (transfer.recipient_confirmed_at) return "Done";
  return transfer.payer_marked_sent_at ? "Waiting for the recipient" : "Waiting for the payer";
}

function getTransferGuidance(
  transfer: SettlementTransfer,
  roleState: ReturnType<typeof getSettlementTransferRoleState> | null,
): string | null {
  if (!transfer.payer_marked_sent_at || transfer.recipient_confirmed_at) return null;

  if (roleState?.isRecipient) {
    return `${transfer.payer.display_name} marked this as sent. Confirm only after the money arrives.`;
  }

  return `Waiting for ${transfer.recipient.display_name} to confirm receipt.`;
}

export function TransferActionDialog({
  action,
  disabled,
  transfer,
  onConfirm,
  context,
}: {
  action: PendingAction;
  disabled: boolean;
  transfer: SettlementTransfer;
  onConfirm: () => void;
  context?: string;
}) {
  const isSentAction = action === "sent";
  const buttonLabel = isSentAction ? "I sent it" : "I received it";
  const title = isSentAction ? "Confirm transfer sent?" : "Confirm transfer received?";
  const description = isSentAction
    ? `You are confirming that you sent money to ${transfer.recipient.display_name}.`
    : `You are confirming that you received money from ${transfer.payer.display_name}.`;

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant={isSentAction ? "default" : "secondary"}
          className="min-h-11 w-full justify-center sm:min-h-0 sm:w-auto"
          disabled={disabled}
        >
          {isSentAction ? <Send className="size-4" /> : <CheckCircle2 className="size-4" />}
          {buttonLabel}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            {context && <span className="mb-2 block font-medium text-foreground">{context}</span>}
            {description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={disabled}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={disabled} onClick={onConfirm}>
            Confirm
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function TransferPerson({
  label,
  name,
  tag,
}: {
  label: "Payer" | "Recipient";
  name: string;
  tag: string | null;
}) {
  return (
    <span className="min-w-0">
      <span className="sr-only">{label}: </span>
      <span className="font-semibold">{name}</span>
      {tag && <span className="ml-1 text-xs text-muted-foreground">{tag}</span>}
    </span>
  );
}

function TransferStatus({ transfer }: { transfer: SettlementTransfer }) {
  const received = Boolean(transfer.recipient_confirmed_at);
  const sent = Boolean(transfer.payer_marked_sent_at);
  return (
    <p className="flex items-center gap-1.5 text-sm">
      {received ? (
        <CheckCircle2 aria-hidden="true" className="size-4 text-emerald-700 dark:text-emerald-400" />
      ) : sent ? (
        <Send aria-hidden="true" className="size-4 text-muted-foreground" />
      ) : (
        <Clock3 aria-hidden="true" className="size-4 text-muted-foreground" />
      )}
      <span className={received ? "font-medium" : undefined}>{received ? "Received" : sent ? "Sent" : "Not sent"}</span>
    </p>
  );
}
