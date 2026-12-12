"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import axios from "axios";
import { usePathname } from "next/navigation";
import { createInitialTripTab } from "@/features/trips/application/initial-trip-tab";
import type { TripDetailResponse } from "@/features/trips/domain/types";
import { bffGetTrip } from "@/features/trips/infrastructure/trips-api";

type TripContextValue = {
  initialTab: ReturnType<typeof createInitialTripTab>;
  tripId: string;
  data: TripDetailResponse | null;
  loading: boolean;
  error: string | null;
  notFound: boolean;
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
  const active = useRef<AbortController | null>(null);
  const [data, setData] = useState<TripDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(async (background = false) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    if (!background) setLoading(true);
    setError(null);
    setNotFound(false);
    try {
      const result = await bffGetTrip(tripId, signal);
      if (!signal.aborted) setData(result);
    } catch (err: unknown) {
      if (signal.aborted || axios.isCancel(err)) return;
      initialTab.clear();
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 403 || status === 404) setNotFound(true);
      else setError("Failed to load trip.");
    } finally {
      if (!signal.aborted) {
        initialLoading.current = false;
        setLoading(false);
      }
    }
  }, [initialTab, tripId]);

  // Defer dispatch until the Strict Mode setup/cleanup replay has finished.
  useEffect(() => {
    initialLoading.current = true;
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed && initialLoading.current) void load();
    });
    return () => {
      disposed = true;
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
      value={{ initialTab, tripId, data, loading, error, notFound, refresh, syncBudget }}
    >
      {children}
    </TripContext.Provider>
  );
}
