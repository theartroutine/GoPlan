import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ApiError } from '@/shared/api/errors';
import { getMemoryStatuses } from '../api';
import { createRenderPollLoop, isTripAccessLost, isUnfinishedMemory, MEMORY_POLL_LIMIT_MS } from '../renderPolling';
import type { TripMemory } from '../types';
import { useVisibleEffect } from './useVisibleEffect';

export function useRenderPolling(
  tripId: string,
  memories: TripMemory[],
  onBatch: (updates: TripMemory[]) => void,
  visible = true,
  onAccessLost?: (error: ApiError) => void,
) {
  const deadlines = useRef(new Map<string, number>());
  const poller = useRef<ReturnType<typeof createRenderPollLoop> | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [pollExpired, setPollExpired] = useState(false);

  const getIds = useCallback(() => {
    const now = Date.now();
    const ids: string[] = [];
    let expired = false;
    for (const [id, deadline] of deadlines.current) {
      if (deadline > now) ids.push(id);
      else expired = true;
    }
    setPollExpired(expired);
    return ids;
  }, []);

  useLayoutEffect(() => {
    const next = new Map<string, number>();
    for (const memory of memories) {
      if (isUnfinishedMemory(memory)) {
        next.set(memory.id, deadlines.current.get(memory.id) ?? Date.now() + MEMORY_POLL_LIMIT_MS);
      }
    }
    const changed = next.size !== deadlines.current.size || [...next.keys()].some((id) => !deadlines.current.has(id));
    deadlines.current = next;
    if (changed) poller.current?.wake();
  }, [memories]);

  useVisibleEffect(useCallback(() => {
    const loop = createRenderPollLoop({
      getIds,
      request: (ids, signal) => getMemoryStatuses(tripId, ids, signal),
      onBatch,
      onError: (error) => {
        if (error && isTripAccessLost(error)) {
          onAccessLost?.(error);
          setPollError(null);
        } else {
          setPollError(error?.message ?? null);
        }
      },
    });
    poller.current = loop;
    loop.wake();
    return () => {
      poller.current = null;
      loop.stop();
    };
  }, [getIds, onAccessLost, onBatch, tripId]), visible);

  return {
    pollError,
    pollExpired,
    resetPolling: () => {
      for (const id of deadlines.current.keys()) {
        deadlines.current.set(id, Date.now() + MEMORY_POLL_LIMIT_MS);
      }
      setPollExpired(false);
      poller.current?.wake();
    },
  };
}
