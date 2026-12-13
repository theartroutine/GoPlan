"use client";

import Link from "next/link";
import { Flag } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { formatExpenseMoney } from "@/features/trips/domain/expenses-money";
import type { TripCloseOut } from "@/features/trips/domain/types";
import { bffCompleteTrip, bffGetTripCloseOut } from "@/features/trips/infrastructure/trips-api";
import { useTripListAccessCheck } from "@/features/trips/presentation/trip-previews";
import { getApiErrorCode, getApiErrorStatus } from "@/shared/http/api-errors";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";

type State = "closed" | "loading" | "saving" | "failed" | "changed" | "settlement" | TripCloseOut;
const linkClass = "inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4";
const settlementMessage = "Finalize the settlement in Expenses before completing this trip.";

function needsSettlement(review: TripCloseOut) {
  return review.expense_count > 0 && !review.settlement_finalized;
}

function Review({ tripId, review }: { tripId: string; review: TripCloseOut }) {
  const base = `/trips/${tripId}`;
  const { expense_count: count, activities, tasks, pending_proposals: proposals } = review;
  const missing = /[1-9]/.test(review.missing_amount);
  const blocked = needsSettlement(review);
  return (
    <div className="min-w-0 space-y-3 text-sm wrap-anywhere">
      <section aria-label="Settlement" className="rounded-lg border bg-muted/40 px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <p className="font-semibold tabular-nums">
            {count ? `${count} expense${count === 1 ? "" : "s"} · ${formatExpenseMoney(review.total_amount, review.currency_code)} ${review.currency_code}`
              : "No expenses to settle"}
          </p>
          <Link className={linkClass} href={`${base}/expenses/report`} prefetch={false}>Expense report</Link>
        </div>
        {blocked ? (
          <div role="alert" className="space-y-1 pb-1 text-destructive">
            <p className="font-semibold">Required before completion</p>
            {missing && <p>{formatExpenseMoney(review.missing_amount, review.currency_code)} still needs to be collected.</p>}
            <p>{settlementMessage}</p>
          </div>
        ) : review.settlement_finalized ? (
          <>
            <p className="font-medium">Settlement finalized</p>
            {review.unsent || review.awaiting_receipt ? (
              <>
                <p>{review.unsent} not sent · {review.awaiting_receipt} awaiting receipt</p>
                <p>Transfers can still be confirmed after completion.</p>
              </>
            ) : <p>No transfers outstanding.</p>}
          </>
        ) : <p>Settlement is not required.</p>}
        {!blocked && (
          <Link className={linkClass} href={`${base}/expenses`} prefetch={false}>
            {review.unsent || review.awaiting_receipt ? "View transfers" : "View expenses"}
          </Link>
        )}
      </section>
      <section aria-label="Optional review">
        <h3 className="font-semibold">Optional review</h3>
        {proposals > 0 ? (
          <div className="py-1">
            <p>{proposals} pending proposal{proposals === 1 ? "" : "s"} will stay excluded and locked after completion.</p>
            <Link className={linkClass} href={`${base}/expenses#proposals`} prefetch={false}>Review proposals</Link>
          </div>
        ) : <p className="pt-1 text-muted-foreground">No pending proposals.</p>}
        <div className="divide-y">
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <Link className={linkClass} href={`${base}/timeline`} prefetch={false}>Itinerary</Link>
            <span>{activities.total ? `${activities.done} of ${activities.total} activities done` : "No activities"}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <Link className={linkClass} href={`${base}/checklist`} prefetch={false}>Checklist</Link>
            <span>{tasks.total ? `${tasks.done} of ${tasks.total} tasks done` : "No tasks"}</span>
          </div>
          <div className="flex flex-wrap gap-x-4">
            <Link className={linkClass} href={`${base}/photos`} prefetch={false}>Trip photos</Link>
            <Link className={linkClass} href={`${base}/memories`} prefetch={false}>Open Memories</Link>
          </div>
        </div>
      </section>
      {review.pending_invitations > 0 && (
        <p className="text-sm font-medium">Pending invitations to cancel · {review.pending_invitations}</p>
      )}
    </div>
  );
}

export function TripCompletionAction({ tripId, refresh }: { tripId: string; refresh: () => Promise<void> }) {
  const [state, setState] = useState<State>("closed");
  const request = useRef<AbortController | null>(null);
  const checkAccess = useTripListAccessCheck();
  const saving = state === "saving";
  const review = typeof state === "object" ? state : null;
  const blocked = state === "settlement" || (review && needsSettlement(review));

  useEffect(() => () => request.current?.abort(), []);

  function failed(error: unknown) {
    const code = getApiErrorCode(error);
    const status = getApiErrorStatus(error);
    if (code === "SETTLEMENT_REQUIRED") return setState("settlement");
    if (code === "CLOSE_OUT_CHANGED") return setState("changed");
    if (status === 403 || status === 404 || status === 409) {
      setState("closed");
      toast.error(status === 409 ? "The trip status has changed." : "You no longer have permission to do that.");
      void refresh();
      return;
    }
    checkAccess(error);
    setState("failed");
  }

  async function load() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState("loading");
    try {
      const result = await bffGetTripCloseOut(tripId, controller.signal);
      if (!controller.signal.aborted) setState(result?.revision ? result : "failed");
    } catch (error) {
      if (!controller.signal.aborted) failed(error);
    }
  }

  async function confirm() {
    if (!review || blocked) return;
    setState("saving");
    try {
      await bffCompleteTrip(tripId, review.revision);
    } catch (error) {
      failed(error);
      return;
    }
    setState("closed");
    await refresh();
  }

  return (
    <AlertDialog open={state !== "closed"} onOpenChange={(open) => {
      if (saving) return;
      if (open) void load();
      else {
        request.current?.abort();
        setState("closed");
      }
    }}>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" className="min-h-11 justify-start rounded-lg px-3 text-sm font-medium">
          <Flag aria-hidden />Complete trip
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="grid-cols-[minmax(0,1fr)] gap-3 p-4 sm:p-6">
        <AlertDialogHeader>
          <AlertDialogTitle>Complete this trip?</AlertDialogTitle>
          <AlertDialogDescription>
            Completion locks trip details, the timeline, checklist and expenses, and cancels pending invitations.
            This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {state === "loading" && <p role="status">Checking trip details…</p>}
        {state === "saving" && <p role="status">Completing trip…</p>}
        {state === "settlement" && <p role="alert" className="text-sm text-destructive">{settlementMessage}</p>}
        {(state === "failed" || state === "changed") && (
          <p role="alert" className="text-sm text-destructive">
            {state === "changed" ? "The trip changed. Review the latest details before confirming."
              : "Could not verify the trip. Reload the review and try again."}
          </p>
        )}
        {review && <Review tripId={tripId} review={review} />}
        <AlertDialogFooter className="flex-row flex-wrap justify-end">
          <AlertDialogCancel disabled={saving} className="min-h-11">Not now</AlertDialogCancel>
          {blocked ? (
            <Button asChild className="min-h-11">
              <Link href={`/trips/${tripId}/expenses${review && /[1-9]/.test(review.missing_amount) ? "?filter=missing" : ""}`}
                prefetch={false}>Go to Expenses</Link>
            </Button>
          ) : review ? (
            <AlertDialogAction className="min-h-11" onClick={(event) => {
              event.preventDefault();
              void confirm();
            }}>Yes, complete</AlertDialogAction>
          ) : (state === "failed" || state === "changed") && (
            <Button className="min-h-11" onClick={() => void load()}>Reload review</Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
