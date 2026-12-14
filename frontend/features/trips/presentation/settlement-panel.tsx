"use client";

import { CheckCircle2, Send } from "lucide-react";

import type { SettlementTransfer } from "@/features/trips/domain/expenses-types";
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
import { Button } from "@/shared/ui/button";

export function TransferActionDialog({
  action,
  disabled,
  transfer,
  onConfirm,
  context,
  describedBy,
  nameOf = (person) => person.display_name,
}: {
  action: "sent" | "received";
  disabled: boolean;
  transfer: SettlementTransfer;
  onConfirm: () => void;
  context?: string;
  /** Ids naming the person and amount, so repeated buttons stay distinguishable. */
  describedBy?: string;
  /** How to name a person; adds their tag when two people share a name. */
  nameOf?: (person: SettlementTransfer["payer"]) => string;
}) {
  const isSentAction = action === "sent";
  const buttonLabel = isSentAction ? "I sent it" : "I received it";
  const title = isSentAction ? "Confirm transfer sent?" : "Confirm transfer received?";
  const description = isSentAction
    ? `You are confirming that you sent money to ${nameOf(transfer.recipient)}.`
    : `You are confirming that you received money from ${nameOf(transfer.payer)}.`;

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild aria-describedby={describedBy}>
        <Button
          type="button"
          size="sm"
          className="min-h-11 w-full justify-center sm:min-h-8 sm:w-auto"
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
