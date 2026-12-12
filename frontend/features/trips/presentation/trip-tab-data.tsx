"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { TripTabRead } from "@/features/trips/application/trip-tab-read";
import { getExpenseErrorMessage } from "@/features/trips/domain/expenses-errors";
import type { ExpenseDashboardResponse } from "@/features/trips/domain/expenses-types";
import type { TimelineResponse } from "@/features/trips/domain/types";
import { getExpensesDashboard } from "@/features/trips/infrastructure/expenses-api";
import { bffGetTimeline } from "@/features/trips/infrastructure/trips-api";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { getApiErrorStatus } from "@/shared/http/api-errors";
import { useTripContext } from "./trip-context";
import { useTripAccessLost, useTripPreviews } from "./trip-previews";

type Reads = {
  timeline: TripTabRead<TimelineResponse>;
  expenses: TripTabRead<ExpenseDashboardResponse>;
};
const Context = createContext<Reads | null>(null);

// Mount inside the viewer/trip key and both membership and media access gates.
export function TripTabDataProvider({ children }: { children: ReactNode }) {
  const { tripId, initialTab } = useTripContext();
  const previews = useTripPreviews();
  const loseAccess = useTripAccessLost();
  const [reads] = useState(() => {
    function checkAccess(error: unknown) {
      if (getApiErrorStatus(error) === 404) {
        loseAccess?.();
      } else {
        previews?.checkAccess(error);
      }
    }

    return {
      timeline: new TripTabRead(
        (signal) => initialTab?.timeline.read(signal) ?? bffGetTimeline(tripId, signal),
        (error) => {
          checkAccess(error);
          return "Failed to load timeline.";
        },
      ),
      expenses: new TripTabRead(
        (signal) => initialTab?.expenses.read(signal) ?? getExpensesDashboard(tripId, { signal }),
        (error) => {
          checkAccess(error);
          return getExpenseErrorMessage(error, "Could not load the expenses dashboard.");
        },
      ),
    };
  });

  useEffect(() => () => {
    reads.timeline.clear();
    reads.expenses.clear();
  }, [reads]);

  return <Context.Provider value={reads}>{children}</Context.Provider>;
}

export function useInvalidateTripTab() {
  const reads = useContext(Context);
  return (tab: keyof Reads) => reads?.[tab].reload();
}

function useReads() {
  const reads = useContext(Context);
  if (!reads) throw new Error("Trip tab must be inside TripTabDataProvider");
  return reads;
}

function useTabRead<T>(read: TripTabRead<T>) {
  const [state, setState] = useState(() => read.initial());
  const [externalRevision, setExternalRevision] = useState(0);
  useEffect(() => read.subscribe({
    result: setState,
    refreshing(fromPreviousVisit) {
      setState((current) => ({
        ...current, loading: true, error: current.data ? current.error : null,
      }));
      if (fromPreviousVisit) setExternalRevision((value) => value + 1);
    },
    failed(error) {
      // Keep a mounted form alive behind the retry dialog. Never retain a preview on failure.
      setState((current) => ({
        data: current.preview ? null : current.data, preview: false, loading: false, error,
      }));
    },
  }), [read]);

  const reload = useCallback(() => read.reload(setState), [read]);
  return { ...state, reload, externalRevision };
}

export function useTimelineData() {
  return useTabRead(useReads().timeline);
}

export function useExpensesData() {
  return useTabRead(useReads().expenses);
}

export function TripTabRefreshError({ error, loading, retry, discard }: {
  error: string;
  loading: boolean;
  retry: () => Promise<void>;
  discard: () => void;
}) {
  return (
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogTitle>Could not refresh trip data</AlertDialogTitle>
        <AlertDialogDescription>
          {error}<br />Retry to continue editing or discard your changes.
        </AlertDialogDescription>
        <AlertDialogFooter>
          <Button variant="outline" disabled={loading} onClick={discard}>Discard changes</Button>
          <AlertDialogCancel variant="default" disabled={loading} onClick={() => void retry()}>
            Try again
          </AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
