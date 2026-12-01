import { useCallback, useRef, useState } from 'react';
import { normalizeApiError, type ApiError } from '@/shared/api/errors';
import { invalidateProtectedAssets } from '@/shared/media/protectedAssetStore';
import { listMemories } from '../api';
import { memoryPosterGroup } from '../posterCache';
import { isTripAccessLost } from '../renderPolling';
import type { TripMemory } from '../types';
import { useVisibleEffect } from './useVisibleEffect';

type LoadMode = 'reconcile' | 'refresh' | 'more';

export function useMemoryFeed(tripId: string, visible: boolean) {
  const [memories, setMemories] = useState<TripMemory[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState<LoadMode | null>(null);
  const [error, setError] = useState<{ message: string; mode: LoadMode } | null>(null);
  const request = useRef<AbortController | null>(null);
  const loadedPages = useRef(0);

  const revokeAccess = useCallback((failure: ApiError) => {
    request.current?.abort();
    loadedPages.current = 0;
    setLoaded(false);
    setMemories([]);
    setNextCursor(null);
    setError({ message: failure.message, mode: 'reconcile' });
    void invalidateProtectedAssets(memoryPosterGroup(tripId));
  }, [tripId]);

  const load = useCallback(async (mode: LoadMode, cursor: string | null = null) => {
    if (request.current && mode === 'more') return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(mode);
    setError(null);

    try {
      const items = new Map<string, TripMemory>();
      const targetPages = mode === 'more' ? 1 : Math.max(1, loadedPages.current);
      let pageCount = 0;
      do {
        const page = await listMemories(tripId, cursor, controller.signal);
        if (controller.signal.aborted) return;
        for (const item of page.items) items.set(item.id, item);
        cursor = page.nextCursor;
        pageCount += 1;
      } while (pageCount < targetPages && cursor);

      setMemories((current) => {
        const byId = new Map(current.map((memory) => [memory.id, memory]));
        if (mode === 'more') {
          return [...current, ...[...items.values()].filter((memory) => !byId.has(memory.id))];
        }
        return [...items.values()].map((memory) => {
          const previous = byId.get(memory.id);
          return previous && Date.parse(previous.updated_at) > Date.parse(memory.updated_at) ? previous : memory;
        });
      });
      loadedPages.current = mode === 'more' ? loadedPages.current + 1 : pageCount;
      setNextCursor(cursor);
      setLoaded(true);
    } catch (failure) {
      if (controller.signal.aborted) return;
      const normalized = normalizeApiError(failure);
      if (isTripAccessLost(normalized)) revokeAccess(normalized);
      else setError({ message: normalized.message, mode });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(null);
      }
    }
  }, [revokeAccess, tripId]);

  useVisibleEffect(useCallback(() => {
    void load('reconcile');
    return () => request.current?.abort();
  }, [load]), visible);

  const insert = useCallback((memory: TripMemory) => {
    setMemories((current) => [memory, ...current.filter((item) => item.id !== memory.id)]);
    setLoaded(true);
  }, []);

  return {
    memories, setMemories, loaded, loading, error, insert, revokeAccess, hasMore: nextCursor !== null,
    refresh: () => void load('refresh'),
    loadMore: () => {
      if (nextCursor) void load('more', nextCursor);
    },
  };
}
