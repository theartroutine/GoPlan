"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

import { TripTabRead } from "@/features/trips/application/trip-tab-read";
import { getTripAttention, type TripAttention } from "@/features/trips/infrastructure/trip-attention-api";
import { useTripInvalidation } from "./trip-invalidation";
import { useTripContext } from "./trip-context";
import { useTripListAccessCheck } from "./trip-previews";

type AttentionState = {
  counts: TripAttention | null;
  failed: boolean;
  invalidate: () => void;
};

const Context = createContext<AttentionState | null>(null);

export function useTripAttention() {
  return useContext(Context);
}

// The surrounding layout is keyed by viewer, trip and role. Never show a cached count.
export function TripAttentionProvider({ children }: { children: ReactNode }) {
  const { tripId, data, refresh } = useTripContext();
  const checkAccess = useTripListAccessCheck();
  const pathname = usePathname();
  const previous = useRef(pathname);
  const role = data?.my_membership.role;
  const status = data?.trip.status;
  const active = data?.my_membership.status === "ACTIVE" && (status === "PLANNING" || status === "ONGOING");
  const [counts, setCounts] = useState<TripAttention | null>(null);
  const [failed, setFailed] = useState(false);
  const [read] = useState(() => new TripTabRead(
    (signal) => getTripAttention(tripId, signal),
    (error) => {
      checkAccess(error);
      return "Could not check pending actions.";
    },
  ));
  const invalidate = useCallback(() => read.invalidate(), [read]);

  useTripInvalidation((domain) => {
    if (active && domain !== "timeline") invalidate();
  });

  useEffect(() => {
    if (!active) return;
    const unsubscribe = read.subscribe({
      result({ data: result }) {
        if (result?.role !== role || result?.status !== status) {
          setCounts(null);
          void refresh({ background: result?.role === role });
          return;
        }
        setCounts(result);
        setFailed(false);
      },
      refreshing() {
        setCounts(null);
        setFailed(false);
      },
      failed() {
        setCounts(null);
        setFailed(true);
      },
    });
    const resume = () => { if (!document.hidden) invalidate(); };
    window.addEventListener("online", resume);
    return () => {
      unsubscribe();
      read.clear();
      window.removeEventListener("online", resume);
    };
  }, [active, invalidate, read, refresh, role, status]);

  useEffect(() => {
    if (previous.current !== pathname && previous.current !== `/trips/${tripId}` && pathname.endsWith("/overview")) {
      invalidate();
    }
    previous.current = pathname;
  }, [invalidate, pathname, tripId]);

  const current = counts?.status === status && counts?.role === role ? counts : null;
  return (
    <Context.Provider value={active ? { counts: current, failed, invalidate } : null}>
      {children}
    </Context.Provider>
  );
}

export function pendingAction(counts: TripAttention | null | undefined, tab: string) {
  if (!counts) return;
  if (tab === "polls" && counts.unvoted_polls) return {
    count: counts.unvoted_polls, description: "Polls awaiting your vote",
  };
  if (tab === "checklist" && counts.assigned_tasks) return {
    count: counts.assigned_tasks, description: "Incomplete tasks assigned to you",
  };
  if (tab === "expenses" && counts.role === "CAPTAIN" && counts.review_proposals) return {
    count: counts.review_proposals, description: "Expense proposals to review",
  };
}

export function AttentionRetry() {
  const state = useTripAttention();
  if (!state?.failed) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 text-sm">
      <span role="status">Couldn’t check pending actions.</span>
      <button type="button" className="min-h-11 px-2 font-medium underline" onClick={state.invalidate}>
        Retry actions
      </button>
    </div>
  );
}
