"use client";

import { useEffect, useState } from "react";

import { useNotifications } from "@/features/notifications/application/notifications-context";
import { getApiErrorStatus } from "@/shared/http/api-errors";
import { readFailure } from "@/shared/http/read-failure";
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
  const [request, setRequest] = useState<{ cursor?: string } | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  function loadPage() {
    if (loading || unavailable) return;
    setLoading(true);
    setError(null);
    setRequest({ cursor: next ?? undefined });
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    async function loadTrips(attempt = 0) {
      try {
        const data = await bffListTrips(
          { ...request, q: q || undefined, status: status ?? undefined },
          signal,
        );
        if (signal.aborted) return;

        setTrips((current) => {
          const byId = new Map(current.map((trip) => [trip.id, trip]));
          for (const trip of data.results) byId.set(trip.id, trip);
          return Array.from(byId.values());
        });
        setNext(data.next);
        setError(null);
        setLoading(false);
      } catch (error) {
        if (signal.aborted) return;

        const status = getApiErrorStatus(error);
        const reason = readFailure(error);
        // Only the automatic first load gets bounded network recovery.
        if (!request && attempt < RETRY_DELAYS_MS.length &&
          (status === null || status >= 500 || (status === 401 && reason === "temporary" && attempt === 0))) {
          retryTimer = setTimeout(() => {
            if (!signal.aborted) {
              void loadTrips(attempt + 1);
            }
          }, RETRY_DELAYS_MS[attempt]);
          return;
        }

        if (reason === "unavailable") {
          setTrips([]);
          setNext(null);
          setUnavailable(true);
          setError("Trips unavailable. Reload to check access.");
        } else {
          setError(status === 429 ? "Too many requests. Please wait before retrying." : LOAD_TRIPS_ERROR_MESSAGE);
        }
        setLoading(false);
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

  return { trips, loading, error, unavailable, hasMore: Boolean(next), loadPage };
}
