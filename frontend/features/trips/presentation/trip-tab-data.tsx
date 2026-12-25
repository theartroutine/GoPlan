"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { getApiErrorResponse } from "@/shared/http/api-errors";
import { TripTabRead } from "@/features/trips/application/trip-tab-read";
import type { ExpenseDashboardResponse, ExpenseReport } from "@/features/trips/domain/expenses-types";
import type { TimelineResponse } from "@/features/trips/domain/types";
import { getExpenseReport, getExpensesDashboard } from "@/features/trips/infrastructure/expenses-api";
import { bffGetTimeline } from "@/features/trips/infrastructure/trips-api";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { TripInvalidations, type TripListener } from "./trip-invalidation";
import { useTripContext } from "./trip-context";
import { useTripAccessLost, useTripListAccessCheck } from "./trip-previews";

type Reads = {
  timeline: TripTabRead<TimelineResponse>;
  expenses: TripTabRead<ExpenseDashboardResponse>;
  report: TripTabRead<ExpenseReport>;
};
const Context = createContext<Reads | null>(null);

// Mount inside the viewer/trip key and both membership and media access gates.
export function TripTabDataProvider({ children }: { children: ReactNode }) {
  const { tripId, initialTab, invalidateTrip, attachTabs } = useTripContext();
  const [listeners] = useState(() => new Set<TripListener>());
  const loseAccess = useTripAccessLost();
  const checkAccess = useTripListAccessCheck();
  const [reads] = useState(() => {
    return {
      timeline: new TripTabRead(
        (signal, recheck) => initialTab?.timeline.read(signal, recheck) ?? bffGetTimeline(tripId, signal),
        (error) => {
          checkAccess(error);
          return "Failed to load timeline.";
        },
      ),
      expenses: new TripTabRead(
        (signal, recheck) => initialTab?.expenses.read(signal, recheck) ?? getExpensesDashboard(tripId, { signal }),
        (error) => {
          checkAccess(error);
          const response = getApiErrorResponse(error);
          if (response?.status === 429) {
            const headers = response.headers;
            const seconds = Number(headers && typeof headers === "object" && "retry-after" in headers
              ? headers["retry-after"] : NaN);
            // Django sends delay-seconds. Keep invalid or absent headers on
            // the ordinary, manual retry path.
            if (Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86400) {
              return { message: "Spending will refresh automatically.", retryAt: Date.now() + seconds * 1000 };
            }
          }
          return "Could not load the expenses dashboard.";
        },
      ),
      report: new TripTabRead(
        (signal, recheck) => initialTab?.report.read(signal, recheck) ?? getExpenseReport(tripId, signal),
        (error) => {
          checkAccess(error);
          return "Could not load the expense report.";
        },
      ),
    };
  });

  useEffect(() => {
    if (!loseAccess) return;
    const notify: TripListener = (domain) => {
      if (domain === "trip" || domain === "all") invalidateTrip();
      for (const listener of listeners) listener(domain);
    };
    return attachTabs({
      invalidate(domain) {
        const shared = domain === "trip" || domain === "all";
        if (shared || domain === "timeline") reads.timeline.invalidate();
        if (shared || domain === "expenses") {
          reads.expenses.invalidate();
          reads.report.invalidate();
        }
        notify(domain);
      },
      joined() {
        reads.timeline.joined();
        reads.expenses.joined();
        reads.report.joined();
        notify("all");
      },
    });
  }, [attachTabs, invalidateTrip, listeners, loseAccess, reads]);

  useEffect(() => () => {
    reads.timeline.clear();
    reads.expenses.clear();
    reads.report.clear();
  }, [reads]);

  return (
    <Context.Provider value={reads}>
      <TripInvalidations.Provider value={listeners}>{children}</TripInvalidations.Provider>
    </Context.Provider>
  );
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
        ...current, retryAt: undefined, loading: true, error: current.data ? current.error : null,
      }));
      if (fromPreviousVisit) setExternalRevision((value) => value + 1);
    },
    rechecking() {
      setState((current) => ({ ...current, rechecking: true }));
    },
    failed(error, retryAt) {
      // Keep a mounted form alive behind the retry dialog. Never retain a preview on failure.
      setState((current) => ({
        data: current.preview ? null : current.data, preview: false, loading: false, error, retryAt,
      }));
    },
  }), [read]);

  /** Pass `keepHint` when no save came before this. */
  const reload = useCallback(async (options?: { keepHint?: boolean }) => {
    await read.reload(setState, options?.keepHint);
  }, [read]);
  return { ...state, reload, externalRevision };
}

export function useTimelineData() {
  return useTabRead(useReads().timeline);
}

export function useExpensesData() {
  return useTabRead(useReads().expenses);
}

export function useExpenseReportData() {
  const report = useReads().report;
  const state = useTabRead(report);
  return { ...state, refreshForDownload: () => report.reload() };
}

export function TripTabRefreshError({ error, loading, retry, discard }: {
  error: string;
  loading: boolean;
  retry?: () => Promise<void>;
  discard: () => void;
}) {
  return (
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogTitle>Could not refresh trip data</AlertDialogTitle>
        <AlertDialogDescription>
          {error}
          {retry && <><br />Retry to continue editing or discard your changes.</>}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <Button variant="outline" disabled={loading} onClick={discard}>Discard changes</Button>
          {retry && (
            <AlertDialogCancel variant="default" disabled={loading} onClick={() => void retry()}>
              Try again
            </AlertDialogCancel>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
