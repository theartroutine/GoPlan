"use client";

import axios from "axios";
import { Ban, PencilLine, Play } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { useRetryKey } from "@/features/trips/application/retry-key";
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
  },
  cancel: {
    verb: "Cancel",
    pending: "Cancelling…",
    description: "Other members will be notified and pending invitations cancelled. This cannot be undone.",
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
  // A retry after a lost start response reuses the key and gets success, not 409.
  const retryKey = useRetryKey();
  const { verb, pending, description } = actions[action];
  const cancelling = action === "cancel";
  const Icon = cancelling ? Ban : Play;

  async function handleConfirm() {
    if (loading) return;
    setLoading(true);
    setFailed(false);
    try {
      await (cancelling ? bffCancelTrip(tripId) : bffStartTrip(tripId, retryKey.take(action)));
      retryKey.settle();
    } catch (err) {
      retryKey.settle(err);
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
          variant="ghost"
          className={`min-h-11 justify-start rounded-lg px-3 text-sm font-medium ${cancelling ? "text-destructive hover:bg-destructive/10 hover:text-destructive" : ""}`}
          disabled={loading}
        >
          <Icon aria-hidden />{verb} trip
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
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t py-2 @rail/trip:flex-col @rail/trip:items-stretch @rail/trip:border-0 @rail/trip:py-0">
      <Link
        href={`/trips/${tripId}/edit`}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-muted"
      >
        <PencilLine aria-hidden="true" className="size-4" />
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
