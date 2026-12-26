"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import { tokenManager } from "@/features/auth/infrastructure/token-manager";
import { useNotifications } from "@/features/notifications/application/notifications-context";
import { wsManager } from "@/features/realtime/infrastructure/ws-manager";
import { getApiErrorStatus } from "@/shared/http/api-errors";
import { readFailure } from "@/shared/http/read-failure";
import { useTripAccessEvents } from "@/features/trips/application/use-trip-access-events";
import type { TripListItem, TripStatus } from "@/features/trips/domain/types";
import { bffListTrips } from "@/features/trips/infrastructure/trips-api";

const LOAD_TRIPS_ERROR_MESSAGE = "Failed to load trips.";
const RETRY_DELAYS_MS = [150, 400];

// router.refresh() preserves the client list. Reset cursors on acceptance,
// never just for opening Notifications or loading older invitation history.
export function useLastDashboardJoin() {
  const { notifications } = useNotifications();
  const [previous, setPrevious] = useState({ notifications, lastJoin: "" });
  if (previous.notifications !== notifications) {
    const pending = new Set(previous.notifications
      .filter((item) => item.notification_type === "TRIP_INVITATION" && item.payload.invitation_status === "PENDING")
      .map((item) => item.id));
    const accepted = notifications.find((item) => pending.has(item.id) && item.payload.invitation_status === "ACCEPTED");
    setPrevious({ notifications, lastJoin: accepted?.id ?? previous.lastJoin });
  }
  return previous.lastJoin;
}

export function useDashboardTrips(status: TripStatus | null, q: string) {
  const [trips, setTrips] = useState<TripListItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // `pages` is how many the list holds once the request succeeds. Without a
  // cursor the request reads them all from the start and replaces the rows.
  const [request, setRequest] = useState<{ cursor?: string; pages: number }>({ pages: 1 });
  const [refreshing, setRefreshing] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const activeRead = useRef<AbortController | null>(null);

  function loadPage() {
    if (loading || unavailable) return;
    setLoading(true);
    setError(null);
    if (error) setRequest({ ...request });
    // The cursor may predate a refresh in flight. Read one more page with it.
    else setRequest({ cursor: refreshing ? undefined : next ?? undefined, pages: request.pages + 1 });
  }

  function refresh() {
    if (unavailable) return;
    // Abort now. Effect cleanup runs after a render, and a late page could land first.
    activeRead.current?.abort();
    setRefreshing(true);
    setRequest(({ pages }) => ({ pages }));
  }

  // Reads that began before the change are discarded, so a late page cannot
  // restore a revoked trip. The next read is authoritative.
  useTripAccessEvents((event) => {
    if (event.kind === "removed") {
      setTrips((current) => current.filter((trip) => trip.id !== event.tripId));
    }
    refresh();
  });

  const onReturn = useEffectEvent(() => {
    if (!document.hidden) refresh();
  });
  useEffect(() => {
    const listener = () => onReturn();
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    activeRead.current = controller;
    const { signal } = controller;
    const session = tokenManager.version();
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    // A lost removal notice can invalidate any earlier page. The socket may
    // still appear connected after the browser has already gone offline.
    let wentOffline = !navigator.onLine;
    window.addEventListener("offline", () => { wentOffline = true; }, { signal, once: true });
    const canResume = () => !wentOffline && wsManager.getStatus() === "connected";

    function denyAccess() {
      setTrips([]);
      setNext(null);
      setUnavailable(true);
      setError("Trips unavailable. Reload to check access.");
      setLoading(false);
      setRefreshing(false);
    }

    // Token renewal keeps the session version. A replacement session must
    // never inherit rows or a cursor from a pending page or retry.
    function isCurrent() {
      if (signal.aborted) return false;
      if (session === tokenManager.version()) return true;
      controller.abort();
      if (!tokenManager.get()) {
        denyAccess();
      } else {
        setTrips([]);
        setNext(null);
        setLoading(true);
        setRequest({ pages: 1 });
      }
      return false;
    }

    async function loadTrips(
      attempt = 0,
      rows: TripListItem[] = [],
      cursor = request.cursor,
      remaining = request.cursor ? 1 : request.pages,
    ) {
      const resumed = rows.length > 0;
      try {
        do {
          const data = await bffListTrips(
            { cursor, q: q || undefined, status: status ?? undefined },
            signal,
          );
          if (!isCurrent()) return;
          if (resumed && !canResume()) {
            // Spend only the remaining retry budget on a fresh read.
            throw new Error("Lost trip access updates during retry.");
          }
          rows.push(...data.results);
          cursor = data.next ?? undefined;
          remaining -= 1;
        } while (cursor && remaining > 0);

        setTrips((current) => {
          const byId = new Map(request.cursor ? current.map((trip) => [trip.id, trip]) : []);
          for (const trip of rows) byId.set(trip.id, trip);
          return Array.from(byId.values());
        });
        setNext(cursor ?? null);
        setError(null);
        setLoading(false);
        setRefreshing(false);
      } catch (error) {
        if (!isCurrent()) return;

        const status = getApiErrorStatus(error);
        const reason = readFailure(error);
        // Share one retry budget across the refresh. Load more stays manual.
        const softAuth = status === 401 && reason === "temporary" && attempt === 0;
        if (!request.cursor && attempt < RETRY_DELAYS_MS.length &&
          (status === null || status >= 500 || softAuth)) {
          retryTimer = setTimeout(() => {
            if (!isCurrent()) return;
            if (softAuth || !canResume()) void loadTrips(attempt + 1);
            else void loadTrips(attempt + 1, rows, cursor, remaining);
          }, RETRY_DELAYS_MS[attempt]);
          return;
        }

        if (reason === "unavailable") return denyAccess();
        setError(status === 429 ? "Too many requests. Please wait before retrying." : LOAD_TRIPS_ERROR_MESSAGE);
        setLoading(false);
        setRefreshing(false);
      }
    }

    void loadTrips();

    return () => {
      controller.abort();
      if (retryTimer) {
        clearTimeout(retryTimer);
      }
    };
  }, [request, q, status]);

  return {
    trips,
    // An emptied list is undecided until the refresh confirms it.
    loading: loading || (refreshing && trips.length === 0),
    error,
    unavailable,
    hasMore: Boolean(next),
    loadPage,
  };
}
