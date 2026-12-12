"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

import { wsManager } from "@/features/realtime/infrastructure/ws-manager";
import { TripTabRead } from "@/features/trips/application/trip-tab-read";
import { getTripAttention, type TripAttention } from "@/features/trips/infrastructure/trip-attention-api";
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

  useEffect(() => {
    if (!active) return;
    const unsubscribe = read.subscribe({
      result({ data: result }) {
        if (result?.role !== role || result?.status !== status) {
          setCounts(null);
          void refresh();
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
    const offHint = wsManager.on("trip.invalidated", ({ trip_id, domain }) => {
      if (trip_id === tripId && (domain === "polls" || domain === "checklist" ||
        domain === "expenses" || domain === "trip")) invalidate();
    });
    const offJoin = wsManager.on("trip.subscribed", ({ trip_id }) => {
      if (trip_id === tripId) read.joined();
    });
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      unsubscribe();
      read.clear();
      offHint();
      offJoin();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [active, invalidate, read, refresh, role, status, tripId]);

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
  if (tab === "overview" && counts.unvoted_polls) return {
    count: counts.unvoted_polls, label: "Vote", description: "Polls awaiting your vote",
  };
  if (tab === "timeline" && counts.assigned_tasks) return {
    count: counts.assigned_tasks, label: "My tasks", description: "Incomplete tasks assigned to you",
  };
  if (tab === "expenses" && counts.role === "CAPTAIN" && counts.review_proposals) return {
    count: counts.review_proposals, label: "Review", description: "Expense proposals to review",
  };
}

export function OverviewAttention({ tripId }: { tripId: string }) {
  const state = useTripAttention();
  const params = useSearchParams();
  if (!state) return null;
  const { counts, failed, invalidate } = state;
  const base = `/trips/${tripId}`;
  const query = new URLSearchParams(params?.toString());
  query.set("polls", "1");
  const links = [
    ["overview", `${base}/overview?${query}#polls`],
    ["timeline", `${base}/timeline?checklist=mine`],
    ["expenses", `${base}/expenses#proposals`],
  ];
  const actions = links.map(([tab, href]) => {
    const action = pendingAction(counts, tab);
    if (!action) return null;
    return (
      <Link key={tab} href={href} prefetch={false} aria-label={`${action.label} ${action.count}. ${action.description}`}
        className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border bg-background px-3 font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2">
        {action.label}
        <span className="min-w-5 rounded-full bg-primary px-1.5 text-center leading-5 text-primary-foreground tabular-nums">
          {action.count}
        </span>
      </Link>
    );
  });
  if (counts && !actions.some(Boolean)) return null;
  return (
    <section aria-label="Your pending actions"
      className="flex min-h-11 flex-wrap items-center gap-1.5 px-4 pt-2 text-xs sm:gap-2 sm:px-6 sm:text-sm">
      {failed ? (
        <>
          <span role="status">Couldn’t check pending actions.</span>
          <button type="button" className="min-h-11 px-2 font-medium underline" onClick={invalidate}>Retry actions</button>
        </>
      ) : counts ? (
        <>
          <h2 className="mr-1 hidden font-semibold sm:block">For you</h2>
          {actions}
        </>
      ) : <span role="status" className="text-muted-foreground">Checking pending actions…</span>}
    </section>
  );
}
