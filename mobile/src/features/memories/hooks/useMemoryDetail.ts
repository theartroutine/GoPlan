import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeApiError, type ApiError } from '@/shared/api/errors';
import { invalidateProtectedAsset, invalidateProtectedAssets } from '@/shared/media/protectedAssetStore';
import { getMemory } from '../api';
import { memoryPosterGroup, memoryPosterKey } from '../posterCache';
import { isTripAccessLost, mergeMemoryStatuses } from '../renderPolling';
import type { TripMemory } from '../types';
import { useRenderPolling } from './useRenderPolling';
import { useVisibleEffect } from './useVisibleEffect';

export function useMemoryDetail(tripId: string, memoryId: string, visible: boolean) {
  const [memory, setMemory] = useState<TripMemory | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  const mounted = useRef(false);

  const revokeAccess = useCallback((failure: ApiError) => {
    request.current?.abort();
    setMemory(null);
    setError(failure);
    if (isTripAccessLost(failure)) {
      void invalidateProtectedAssets(memoryPosterGroup(tripId));
    } else {
      void invalidateProtectedAsset(memoryPosterKey(tripId, memoryId));
    }
  }, [memoryId, tripId]);

  const refresh = useCallback(async () => {
    if (mutation.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(null);
    try {
      const result = await getMemory(tripId, memoryId, controller.signal);
      if (!controller.signal.aborted) {
        setMemory((current) => current && Date.parse(current.updated_at) > Date.parse(result.updated_at) ? current : result);
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        const nextError = normalizeApiError(failure);
        if ([401, 403, 404].includes(nextError.status ?? 0)) revokeAccess(nextError);
        else setError(nextError);
      }
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [memoryId, revokeAccess, tripId]);

  useVisibleEffect(useCallback(() => {
    void refresh();
    return () => request.current?.abort();
  }, [refresh]), visible);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      mutation.current?.abort();
    };
  }, []);

  const onBatch = useCallback((updates: TripMemory[]) => {
    if (!mutation.current) {
      setMemory((current) => current ? mergeMemoryStatuses([current], updates)[0] : current);
    }
  }, []);
  const polling = useRenderPolling(tripId, memory ? [memory] : [], onBatch, visible, revokeAccess);

  const mutate = async (operation: (signal: AbortSignal) => Promise<void>): Promise<void> => {
    if (!mounted.current || mutation.current) return;
    request.current?.abort();
    const controller = new AbortController();
    mutation.current = controller;
    setBusy(true);
    setActionError(null);
    try {
      await operation(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) setActionError(normalizeApiError(failure));
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return { memory, setMemory, error, actionError, busy, mutate, refresh, ...polling };
}
