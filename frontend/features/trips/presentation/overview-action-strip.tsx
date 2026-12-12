"use client";

import axios from "axios";
import { PencilLine } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { canManageTrip } from "@/features/trips/domain/trip-permissions";
import type { TripRole, TripStatus } from "@/features/trips/domain/types";
import { bffCancelTrip, bffStartTrip } from "@/features/trips/infrastructure/trips-api";
import { TripCompletionAction } from "./trip-completion-action";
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

const actions = {
  start: {
    verb: "Start",
    pending: "Starting…",
    description: "The trip will be ongoing immediately. You cannot move it back to planning.",
    submit: bffStartTrip,
  },
  cancel: {
    verb: "Cancel",
    pending: "Cancelling…",
    description: "Other members will be notified and pending invitations cancelled. This cannot be undone.",
    submit: bffCancelTrip,
  },
};

type Props = {
  tripId: string;
  role: TripRole;
  status: TripStatus;
  refresh: () => Promise<void>;
};

function TripAction({
  action, tripId, refresh,
}: Pick<Props, "tripId" | "refresh"> & { action: keyof typeof actions }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const { verb, pending, description, submit } = actions[action];
  const cancelling = action === "cancel";

  async function handleConfirm() {
    if (loading) return;
    setLoading(true);
    setFailed(false);
    try {
      await submit(tripId);
    } catch (err) {
      const response = axios.isAxiosError<{ error_code?: string }>(err) ? err.response : undefined;
      const status = response?.status;
      if (status !== 403 && status !== 404 && status !== 409) {
        setFailed(true);
        setLoading(false);
        return;
      }
      toast.error(status === 409 ? "The trip status has changed." : "You no longer have permission to do that.");
    }
    setOpen(false);
    await refresh();
    setLoading(false);
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (loading) return;
        setOpen(next);
        setFailed(false);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button
          variant={cancelling ? "outline" : "default"}
          className={`min-h-11 cursor-pointer rounded-full px-3 text-xs font-semibold sm:min-h-9 ${cancelling ? "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 hover:text-rose-800" : ""}`}
          disabled={loading}
        >
          {verb} trip
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm" className="max-h-[90dvh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>{verb} this trip?</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {failed && (
          <p role="alert" className="text-center text-sm text-destructive">
            Could not {action} the trip. Please try again.
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={loading} className="min-h-11 px-2 text-xs sm:min-h-9">
            {cancelling ? "Keep trip" : "Not now"}
          </AlertDialogCancel>
          <AlertDialogAction
            className="min-h-11 px-2 text-xs sm:min-h-9"
            variant={cancelling ? "destructive" : "default"}
            disabled={loading}
            onClick={(event) => {
              event.preventDefault();
              void handleConfirm();
            }}
          >
            {loading ? pending : `Yes, ${action}`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function OverviewActionStrip({ tripId, role, status, refresh }: Props) {
  if (!canManageTrip(role, status)) return null;

  return (
    <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3 sm:px-6">
      <Link
        href={`/trips/${tripId}/edit`}
        className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border/80 bg-background px-3 text-xs font-semibold text-foreground/80 transition-colors hover:border-foreground/30 hover:bg-muted hover:text-foreground sm:min-h-9"
      >
        <PencilLine aria-hidden="true" className="size-3" />
        Edit trip
      </Link>
      {status === "PLANNING" ? (
        <TripAction action="start" tripId={tripId} refresh={refresh} />
      ) : (
        <TripCompletionAction tripId={tripId} refresh={refresh} />
      )}
      <TripAction action="cancel" tripId={tripId} refresh={refresh} />
    </div>
  );
}
