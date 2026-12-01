import { useCallback, useRef, useState } from 'react';
import { normalizeApiError } from '@/shared/api/errors';
import type { CursorPage } from '@/shared/api/pagination';
import { listMemories } from '../api';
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

  const load = useCallback(async (mode: LoadMode, cursor: string | null = null) => {
    if (request.current && mode === 'more') return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(mode);
    setError(null);

    try {
      const page: CursorPage<TripMemory> = await listMemories(tripId, cursor, controller.signal);
      if (controller.signal.aborted) return;
      setMemories((current) => {
        const byId = new Map(current.map((memory) => [memory.id, memory]));
        if (mode === 'more') {
          return [...current, ...page.items.filter((memory) => !byId.has(memory.id))];
        }
        return page.items.map((memory) => {
          const previous = byId.get(memory.id);
          return previous && Date.parse(previous.updated_at) > Date.parse(memory.updated_at) ? previous : memory;
        });
      });
      setNextCursor(page.nextCursor);
      setLoaded(true);
    } catch (failure) {
      if (!controller.signal.aborted) setError({ message: normalizeApiError(failure).message, mode });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(null);
      }
    }
  }, [tripId]);

  useVisibleEffect(useCallback(() => {
    void load('reconcile');
    return () => request.current?.abort();
  }, [load]), visible);

  const insert = useCallback((memory: TripMemory) => {
    setMemories((current) => [memory, ...current.filter((item) => item.id !== memory.id)]);
    setLoaded(true);
  }, []);

  return {
    memories, setMemories, loaded, loading, error, insert, hasMore: nextCursor !== null,
    refresh: () => void load('refresh'),
    loadMore: () => {
      if (nextCursor) void load('more', nextCursor);
    },
  };
}
