"use client";

import { useEffect, useEffectEvent, useState } from "react";

import { readFailure, type ReadFailure } from "@/shared/http/read-failure";

type Page<T> = { results: T[] } & ({ nextCursor: string | null } | { next: string | null });

// Each list belongs to one mounted viewer and resource. Advance only on success.
export function useCursorList<T>(
  read: (cursor: string | undefined, signal: AbortSignal) => Promise<Page<T>>,
  key: (item: T) => string,
  { ready = true, onError }: { ready?: boolean; onError?: (error: unknown) => void } = {},
) {
  const [items, setItems] = useState<T[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [request, setRequest] = useState<{ cursor?: string } | null>({});
  const [failure, setFailure] = useState<ReadFailure | null>(null);

  const load = useEffectEvent(async (cursor: string | undefined, signal: AbortSignal) => {
    try {
      const page = await read(cursor, signal);
      if (signal.aborted) return;
      // A local upload or creation can finish while the first page is in flight.
      setItems((current) => {
        const byId = new Map(current.map((item) => [key(item), item]));
        for (const item of page.results) {
          if (!byId.has(key(item))) byId.set(key(item), item);
        }
        return Array.from(byId.values());
      });
      setNext("nextCursor" in page ? page.nextCursor : page.next);
    } catch (error) {
      if (signal.aborted) return;
      const reason = readFailure(error);
      // A temporary refresh failure does not revoke previously authorized pages.
      if (!cursor || reason === "unavailable") onError?.(error);
      if (reason === "unavailable") {
        setItems([]);
        setNext(null);
      }
      setFailure(reason);
    } finally {
      if (!signal.aborted) setRequest(null);
    }
  });

  useEffect(() => {
    if (!request || !ready) return;
    const controller = new AbortController();
    void load(request.cursor, controller.signal);
    return () => controller.abort();
  }, [ready, request]);

  function loadPage() {
    if (request || failure === "unavailable" || (!next && !failure)) return;
    setFailure(null);
    setRequest({ cursor: next ?? undefined });
  }

  return {
    items, setItems, failure, loadPage,
    loading: request !== null && !request.cursor,
    loadingMore: Boolean(request?.cursor),
    hasMore: Boolean(next),
    empty: !request && !failure && !next && items.length === 0,
  };
}
