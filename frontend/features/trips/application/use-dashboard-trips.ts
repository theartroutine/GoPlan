"use client";

import axios from "axios";
import { useEffect, useState } from "react";

import type { TripListItem, TripStatus } from "@/features/trips/domain/types";
import { bffListTrips } from "@/features/trips/infrastructure/trips-api";

const LOAD_TRIPS_ERROR_MESSAGE = "Failed to load trips.";
const RETRY_DELAYS_MS = [150, 400];
const SOFT_AUTH_ERROR_CODE = "refresh_auth_soft_failed";

type ErrorPayload = {
  code?: unknown;
};

function extractErrorCode(data: unknown): string | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null;
  }

  const code = (data as ErrorPayload).code;
  return typeof code === "string" ? code : null;
}

function isRetryableTripLoadError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) {
    return true;
  }

  const status = error.response?.status;
  if (typeof status !== "number") {
    return true;
  }

  if (status === 401) {
    return extractErrorCode(error.response?.data) === SOFT_AUTH_ERROR_CODE;
  }

  return status === 429 || status >= 500;
}

export function useDashboardTrips(status: TripStatus | null, q: string) {
  const [trips, setTrips] = useState<TripListItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [request, setRequest] = useState<{ cursor?: string }>({});

  function loadPage() {
    if (loading) return;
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

        const shouldRetry =
          attempt < RETRY_DELAYS_MS.length &&
          isRetryableTripLoadError(error);

        if (shouldRetry) {
          retryTimer = setTimeout(() => {
            if (!signal.aborted) {
              void loadTrips(attempt + 1);
            }
          }, RETRY_DELAYS_MS[attempt]);
          return;
        }

        setError(LOAD_TRIPS_ERROR_MESSAGE);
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

  return { trips, loading, error, hasMore: Boolean(next), loadPage };
}
