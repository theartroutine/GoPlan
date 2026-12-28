"use client";

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { retryAfterMs } from "@/features/auth/application/session-retry";
import type { TripMemoryVideo } from "@/features/trips/domain/memory-types";
import { bffListTripMemoryStatuses } from "@/features/trips/infrastructure/memories-api";
import { useTripPreviews } from "@/features/trips/presentation/trip-previews";
import { getApiErrorStatus } from "@/shared/http/api-errors";
import { readFailure } from "@/shared/http/read-failure";

const POLL_INTERVAL_MS = 15_000;
const POLL_BACKOFF_AFTER_MS = 10 * 60_000;
const POLL_BACKOFF_INTERVAL_MS = 60_000;
const POLL_STOP_AFTER_MS = 30 * 60_000;
const THROTTLE_FALLBACK_MS = 60_000;
/** The first request after a phone wakes often fails, so a return gets a few tries. */
const RETURN_ATTEMPTS = 3;
/** The status endpoint rejects more IDs than this. */
const MAX_STATUS_IDS = 10;

const STILL_WAITING = "Still being made. Check again in a few minutes.";
const CHECK_FAILED = "Could not check this video. Try again.";

type PollState = {
  firstSeenAt: number;
  lastPolledAt: number;
  status: TripMemoryVideo["status"];
  updatedAt: string;
  /** Checks left from the last return to the tab or network. They ignore the cutoff. */
  returnAttempts: number;
};

/** Shown on a video that automatic checks have given up on. */
export type MemoryStatusCheck = {
  checking: boolean;
  /** Outcome of the last check the person asked for. */
  message: string | null;
};

type StalledMemory = MemoryStatusCheck & { status: TripMemoryVideo["status"] };

export function isMemoryInProgress(memory: TripMemoryVideo): boolean {
  return memory.status === "queued" || memory.status === "rendering";
}

// A status poll that started before a rename can resolve after it; keep the newer row.
function newerMemory(
  current: TripMemoryVideo,
  incoming: TripMemoryVideo | undefined,
): TripMemoryVideo {
  if (!incoming) return current;
  return Date.parse(incoming.updated_at) < Date.parse(current.updated_at) ? current : incoming;
}

// Rows left out of a response are removed, so check the whole response first.
function isRequestedRow(memory: TripMemoryVideo | undefined, tripId: string, ids: string[]): boolean {
  return memory !== undefined && ids.includes(memory.id) && memory.trip_id === tripId &&
    ["queued", "rendering", "ready", "failed"].includes(memory.status) &&
    Number.isFinite(Date.parse(memory.updated_at)) && typeof memory.title === "string" &&
    typeof memory.music?.title === "string" && typeof memory.share?.enabled === "boolean";
}

function isExpired(state: PollState, now: number): boolean {
  return now - state.firstSeenAt >= POLL_STOP_AFTER_MS;
}

function isDue(state: PollState, now: number): boolean {
  const idleMs = now - state.lastPolledAt;
  if (state.returnAttempts > 0) return idleMs >= POLL_INTERVAL_MS;
  if (isExpired(state, now)) return false;
  const backoffStartAt = state.firstSeenAt + POLL_BACKOFF_AFTER_MS;
  if (now < backoffStartAt) return idleMs >= POLL_INTERVAL_MS;
  return now - Math.max(state.lastPolledAt, backoffStartAt) >= POLL_BACKOFF_INTERVAL_MS;
}

function throttledMessage(waitMs: number): string {
  const seconds = Math.ceil(waitMs / 1000);
  const wait = seconds < 60
    ? `${seconds} ${seconds === 1 ? "second" : "seconds"}`
    : `${Math.ceil(seconds / 60)} ${seconds === 60 ? "minute" : "minutes"}`;
  return `Too many requests. Try again in ${wait}.`;
}

/**
 * Follows videos that are still being made. Automatic checks pause while the tab
 * is hidden or offline and stop at the cutoff. Every request only reads status.
 */
export function useMemoryStatus(
  tripId: string,
  memories: TripMemoryVideo[],
  setMemories: Dispatch<SetStateAction<TripMemoryVideo[]>>,
) {
  const previews = useTripPreviews();
  const [stalled, setStalled] = useState<ReadonlyMap<string, StalledMemory>>(new Map());
  const pollStatesRef = useRef<Map<string, PollState>>(new Map());
  const requestedRef = useRef<Set<string>>(new Set());
  const pausedUntilRef = useRef(0);
  const pollRef = useRef<() => void>(() => {});
  const hasActiveMemory = memories.some(isMemoryInProgress);

  useEffect(() => {
    const now = Date.now();
    const previous = pollStatesRef.current;
    pollStatesRef.current = new Map(memories.filter(isMemoryInProgress).map((memory) => {
      const existing = previous.get(memory.id);
      // Moving from queued to rendering is progress and starts a new round. A rename is not.
      const round = existing?.status === memory.status
        ? existing
        : { firstSeenAt: now, lastPolledAt: now, returnAttempts: 0 };
      return [memory.id, { ...round, status: memory.status, updatedAt: memory.updated_at }];
    }));
  }, [memories]);

  useEffect(() => {
    if (!hasActiveMemory) return;

    const requested = requestedRef.current;
    let controller: AbortController | null = null;

    function updateStalled(ids: string[], check: MemoryStatusCheck, asked: Map<string, PollState>) {
      if (ids.length === 0) return;
      setStalled((current) => {
        const next = new Map(current);
        for (const id of ids) {
          const state = asked.get(id);
          if (state) next.set(id, { ...check, status: state.status });
        }
        return next;
      });
    }

    // Automatic checks ended without a result, so offer the manual one.
    function offerManualCheck() {
      const now = Date.now();
      const expired = [...pollStatesRef.current].filter(([, state]) => isExpired(state, now));
      setStalled((current) => {
        const missing = expired.filter(([id, state]) => current.get(id)?.status !== state.status);
        if (missing.length === 0) return current;
        const next = new Map(current);
        for (const [id, { status }] of missing) {
          next.set(id, { checking: false, message: null, status });
        }
        return next;
      });
    }

    async function poll() {
      if (controller) return;
      const now = Date.now();
      const states = pollStatesRef.current;
      const asked = new Map(states);
      // A video can finish or disappear while its check waits for another request.
      for (const id of requested) if (!states.has(id)) requested.delete(id);
      const manual = [...requested];
      const pauseMs = pausedUntilRef.current - now;
      if (pauseMs > 0) {
        requested.clear();
        updateStalled(manual, { checking: false, message: throttledMessage(pauseMs) }, asked);
      }
      const automatic = pauseMs <= 0 && !document.hidden && navigator.onLine;
      const due = automatic
        ? [...states]
          .filter(([id, state]) => !requested.has(id) && isDue(state, now))
          // The longest wait goes first, so a full batch cannot starve the rest.
          .sort(([, a], [, b]) => a.lastPolledAt - b.lastPolledAt)
          .map(([id]) => id)
        : [];
      const ids = pauseMs > 0 ? [] : [...manual, ...due].slice(0, MAX_STATUS_IDS);
      if (ids.length === 0) {
        if (!document.hidden) offerManualCheck();
        return;
      }

      for (const id of ids) {
        requested.delete(id);
        const state = states.get(id);
        if (state) {
          states.set(id, {
            ...state,
            lastPolledAt: now,
            returnAttempts: Math.max(0, state.returnAttempts - 1),
          });
        }
      }

      const request = new AbortController();
      controller = request;
      let message = STILL_WAITING;
      try {
        const { results } = await bffListTripMemoryStatuses(tripId, ids, { signal: request.signal });
        if (request.signal.aborted) return;
        if (!Array.isArray(results) || !results.every((memory) => isRequestedRow(memory, tripId, ids))) {
          throw new Error("Unexpected memory status response");
        }
        for (const id of ids) {
          const state = pollStatesRef.current.get(id);
          if (state) pollStatesRef.current.set(id, { ...state, returnAttempts: 0 });
        }
        const updates = new Map(results.map((memory) => [memory.id, memory]));
        // The endpoint returns every requested video that still exists in the trip.
        const deleted = new Set(ids.filter((id) => !updates.has(id)));
        setMemories((current) =>
          current
            .filter((memory) => !deleted.has(memory.id) || memory.updated_at !== asked.get(memory.id)?.updatedAt)
            .map((memory) => newerMemory(memory, updates.get(memory.id))),
        );
      } catch (error) {
        if (request.signal.aborted) return;
        // A temporary failure must not hide the list or an unsaved title. A later check can recover.
        if (readFailure(error) === "unavailable") previews?.checkAccess(error);
        const throttled = getApiErrorStatus(error) === 429;
        const waitMs = retryAfterMs(error) ?? (throttled ? THROTTLE_FALLBACK_MS : 0);
        pausedUntilRef.current = Date.now() + waitMs;
        message = throttled ? throttledMessage(waitMs) : CHECK_FAILED;
      }
      controller = null;
      updateStalled(ids.filter((id) => manual.includes(id)), { checking: false, message }, asked);
      offerManualCheck();
      if (requested.size > 0) void poll();
    }

    function resume() {
      if (document.hidden) return;
      for (const [id, state] of pollStatesRef.current) {
        pollStatesRef.current.set(id, { ...state, returnAttempts: RETURN_ATTEMPTS });
      }
      void poll();
    }

    pollRef.current = () => void poll();
    const interval = window.setInterval(() => void poll(), POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      controller?.abort();
      requested.clear();
      pollRef.current = () => {};
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [hasActiveMemory, previews, setMemories, tripId]);

  const checkStatus = useCallback((memory: TripMemoryVideo) => {
    if (stalled.get(memory.id)?.checking) return;
    setStalled((current) => new Map(current).set(memory.id, {
      checking: true, message: null, status: memory.status,
    }));
    requestedRef.current.add(memory.id);
    pollRef.current();
  }, [stalled]);

  /** Null while automatic checks still cover the video. */
  function statusCheckFor(memory: TripMemoryVideo): MemoryStatusCheck | null {
    const check = stalled.get(memory.id);
    return check && isMemoryInProgress(memory) && check.status === memory.status ? check : null;
  }

  return { checkStatus, statusCheckFor };
}
