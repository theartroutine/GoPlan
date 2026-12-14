"use client";

import { useState } from "react";
import { toast } from "sonner";

import type { TripMemberItem } from "@/features/trips/domain/types";
import { transferCaptaincy } from "@/features/trips/infrastructure/captaincy-api";
import { getApiErrorStatus } from "@/shared/http/api-errors";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { useTripContext } from "./trip-context";

function identity({ user }: TripMemberItem) {
  return user.identify_tag ? `${user.display_name} (@${user.identify_tag})` : user.display_name;
}

export function TransferCaptaincy({ captainId, candidates, revision }: {
  captainId: string;
  candidates: TripMemberItem[];
  revision: string;
}) {
  const { tripId, refresh } = useTripContext();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const recipient = candidates.find((member) => member.membership_id === selected);

  async function confirm() {
    if (!recipient || saving) return;
    const notice = {
      id: `captaincy-${tripId}`,
      position: "bottom-center" as const,
      style: {
        bottom: "calc(4rem + env(safe-area-inset-bottom))",
        background: "var(--card)",
        color: "var(--card-foreground)",
        borderColor: "var(--border)",
      },
    };
    setSaving(true);
    setError("");
    try {
      await transferCaptaincy(tripId, {
        captain_membership_id: captainId,
        target_membership_id: recipient.membership_id,
        trip_updated_at: revision,
      });
      toast.success(`${recipient.user.display_name} is now captain. You’re still a member.`, notice);
    } catch (err) {
      const status = getApiErrorStatus(err);
      if (!status || status >= 500 || status === 429) {
        setSaving(false);
        setError(status === 429
          ? "Too many requests. Wait before trying again."
          : "Could not confirm the transfer. Try again or reload to check who is captain.");
        return;
      }
      toast.error("The trip or your permissions changed. Check the current members.", notice);
    }
    setOpen(false);
    await refresh();
  }

  if (!candidates.length) {
    return <p className="text-sm text-muted-foreground">Invite another member so you can transfer captaincy before leaving.</p>;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-muted-foreground">Transfer captaincy before leaving this trip.</p>
      <AlertDialog open={open} onOpenChange={(next) => {
        if (saving) return;
        setSelected("");
        setError("");
        setOpen(next);
      }}>
        <AlertDialogTrigger asChild>
          <Button variant="outline" size="sm" className="min-h-11">Transfer captaincy</Button>
        </AlertDialogTrigger>
        <AlertDialogContent className="grid-cols-1 sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>Transfer captaincy?</AlertDialogTitle>
            <AlertDialogDescription>
              You’ll stay in the trip as a member and lose captain controls immediately.
              Only the new captain can transfer the role back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="grid min-w-0 grid-cols-1 gap-2 text-sm font-medium">
            New captain
            <select
              className="h-11 w-full min-w-0 rounded-lg border bg-background px-3 text-base"
              value={recipient?.membership_id ?? ""}
              disabled={saving}
              onChange={(event) => { setSelected(event.target.value); setError(""); }}
            >
              <option value="" disabled>Choose a member</option>
              {candidates.map((member) => (
                <option key={member.membership_id} value={member.membership_id}>{identity(member)}</option>
              ))}
            </select>
          </label>
          {recipient && (
            <p aria-live="polite" className="wrap-anywhere text-sm">
              <strong>{identity(recipient)}</strong> will manage members, the timeline and expenses.
            </p>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <AlertDialogFooter className="any-pointer-coarse:[&>button]:min-h-11">
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <Button disabled={!recipient} aria-disabled={saving} onClick={confirm}>
              {saving ? "Transferring…" : "Confirm transfer"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
