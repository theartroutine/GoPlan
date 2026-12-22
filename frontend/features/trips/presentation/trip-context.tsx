"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import axios from "axios";
import { usePathname } from "next/navigation";
import { createInitialTripTab } from "@/features/trips/application/initial-trip-tab";
import { subscribeTripTabs, type TripInvalidation } from "@/features/trips/application/trip-tab-sync";
import type { TripDetailResponse } from "@/features/trips/domain/types";
import { bffGetTrip } from "@/features/trips/infrastructure/trips-api";

type MountedTabs = {
  invalidate: (domain: TripInvalidation) => void;
  joined: () => void;
  loseAccess: () => void;
};

type TripContextValue = {
  initialTab: ReturnType<typeof createInitialTripTab>;
  tripId: string;
  data: TripDetailResponse | null;
  loading: boolean;
  error: string | null;
  notFound: boolean;
  invalidateTrip: () => void;
  attachTabs: (tabs: MountedTabs) => () => void;
  syncBudget: (estimate: string | null, currency: string) => void;
  refresh: (options?: { background?: boolean }) => Promise<void>;
};

const TripContext = createContext<TripContextValue | null>(null);

export function useTripContext(): TripContextValue {
  const ctx = useContext(TripContext);
  if (!ctx) throw new Error("useTripContext must be used within TripProvider");
  return ctx;
}

export function TripProvider({
  tripId,
  children,
}: {
  tripId: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [initialTab] = useState(() => createInitialTripTab(tripId));
  const initialLoading = useRef(true);
  const queued = useRef<ReturnType<typeof setTimeout> | null>(null);
  const active = useRef<AbortController | null>(null);
  // Set from the start of a foreground read, and from any response, until the page
  // showing it can receive events. A change or the first acknowledgement in between
  // calls for one more read. A denial discards the response.
  const opening = useRef(false);
  const recheck = useRef(false);
  // Private detail that a page hidden by a temporary error could show again.
  const held = useRef(false);
  const latestRead = useRef(0);
  const shownRead = useRef(0);
  const [arrivedRead, setArrivedRead] = useState(0);
  const [data, setData] = useState<TripDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(async (background = false) => {
    if (queued.current) clearTimeout(queued.current);
    queued.current = null;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    recheck.current = false;
    const id = ++latestRead.current;
    if (!background) {
      opening.current = true;
      held.current = false;
      setLoading(true);
      setError(null);
      setData(null);
    }
    setNotFound(false);
    try {
      const result = await bffGetTrip(tripId, signal);
      if (!signal.aborted) {
        setData(result);
        setError(null);
        opening.current = true;
        held.current = true;
        setArrivedRead(id);
      }
    } catch (err: unknown) {
      if (signal.aborted || axios.isCancel(err)) return;
      opening.current = false;
      initialTab.clear();
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 401 || status === 403 || status === 404) {
        held.current = false;
        setData(null);
      }
      if (status === 403 || status === 404) setNotFound(true);
      else setError("Failed to load trip.");
    } finally {
      if (!signal.aborted) {
        initialLoading.current = false;
        setLoading(false);
      }
    }
  }, [initialTab, tripId]);

  const invalidateTrip = useCallback(() => {
    if (opening.current) {
      recheck.current = true;
      return;
    }
    if (queued.current) return;
    // The previous read may predate the commit. A manual refresh consumes this timer.
    active.current?.abort();
    queued.current = setTimeout(() => void load(true), 150);
  }, [load]);

  // Defer dispatch until the Strict Mode setup/cleanup replay has finished.
  useEffect(() => {
    initialLoading.current = true;
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed && initialLoading.current) void load();
    });
    return () => {
      disposed = true;
      if (queued.current) clearTimeout(queued.current);
      active.current?.abort();
    };
  }, [load]);

  useEffect(() => {
    const readsExpenses = pathname === `/trips/${tripId}/expenses` || pathname === `/trips/${tripId}/overview`;
    const tab = pathname === `/trips/${tripId}/timeline` ? initialTab.timeline
      : pathname === `/trips/${tripId}/expenses/report` ? initialTab.report
      : readsExpenses ? initialTab.expenses : null;
    if (!tab || !initialLoading.current) return;
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed && initialLoading.current) tab.start();
    });
    return () => {
      disposed = true;
      tab.clear();
    };
  }, [initialTab, pathname, tripId]);

  const refresh = useCallback(async ({ background = false } = {}) => {
    initialLoading.current = false;
    initialTab.clear();
    await load(background);
  }, [initialTab, load]);

  // Own the subscription beside the detail read, not inside the page it reveals.
  // Reads that start after the acknowledgement have no gap to close, and a
  // foreground refresh keeps the same subscription.
  const tabs = useRef<MountedTabs | null>(null);
  const denied = useRef(false);
  const [subscription, setSubscription] = useState(0);
  const settle = useCallback(() => {
    if (!tabs.current || (opening.current && shownRead.current !== latestRead.current)) return;
    opening.current = false;
    if (recheck.current) {
      recheck.current = false;
      invalidateTrip();
    }
  }, [invalidateTrip]);
  // Runs after the page's own effects. A page that mounts later settles in attachTabs.
  useEffect(() => {
    shownRead.current = arrivedRead;
    settle();
  }, [arrivedRead, settle]);

  useEffect(() => subscribeTripTabs(tripId, (domain) => {
    const shared = domain === "trip" || domain === "all";
    if (shared || domain === "timeline") initialTab.timeline.clear();
    if (shared || domain === "expenses") {
      initialTab.expenses.clear();
      initialTab.report.clear();
    }
    if (shared && (opening.current || !tabs.current)) recheck.current = true;
    tabs.current?.invalidate(domain);
  }, () => {
    denied.current = true;
    tabs.current?.loseAccess();
    // A success that started before the denial must not bring the trip back,
    // whether it is still arriving or hidden behind a retry.
    if (opening.current || (held.current && !tabs.current)) {
      void refresh();
      return;
    }
    if (queued.current) clearTimeout(queued.current);
    queued.current = null;
    active.current?.abort();
  }, () => {
    initialTab.joined();
    if (opening.current || !tabs.current) recheck.current = true;
    tabs.current?.joined();
  }), [initialTab, refresh, subscription, tripId]);

  const attachTabs = useCallback((mounted: MountedTabs) => {
    tabs.current = mounted;
    // The server dropped a denied subscription. A page that opens again needs a new one.
    if (denied.current) {
      denied.current = false;
      setSubscription((current) => current + 1);
    }
    settle();
    return () => {
      if (tabs.current === mounted) tabs.current = null;
    };
  }, [settle]);

  // The edit form mounts from this layout after a live Overview update.
  const syncBudget = useCallback((estimate: string | null, currency: string) => {
    setData((current) => {
      if (!current || (current.trip.budget_estimate === estimate && current.trip.currency_code === currency)) {
        return current;
      }
      return { ...current, trip: { ...current.trip, budget_estimate: estimate, currency_code: currency } };
    });
  }, []);

  return (
    <TripContext.Provider
      value={{ initialTab, tripId, data, loading, error, notFound, refresh, invalidateTrip, attachTabs, syncBudget }}
    >
      {children}
    </TripContext.Provider>
  );
}
