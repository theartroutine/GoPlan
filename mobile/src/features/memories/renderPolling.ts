import { normalizeApiError, type ApiError } from '@/shared/api/errors';
import type { TripMemory } from './types';

export const MEMORY_POLL_INTERVAL_MS = 6_000;
export const MEMORY_POLL_LIMIT_MS = 15 * 60_000;
const MAX_BACKOFF_MS = 60_000;
const MAX_IDS_PER_REQUEST = 10;

export function isTripAccessLost(error: ApiError): boolean {
  return error.errorCode === 'TRIP_NOT_FOUND' || error.status === 401 || error.status === 403;
}

export function isUnfinishedMemory(memory: TripMemory): boolean {
  return memory.status === 'queued' || memory.status === 'rendering';
}

export async function pollMemoryBatches(
  ids: string[],
  signal: AbortSignal,
  request: (ids: string[], signal: AbortSignal) => Promise<TripMemory[]>,
  onBatch: (memories: TripMemory[]) => void,
): Promise<void> {
  for (let offset = 0; offset < ids.length && !signal.aborted; offset += MAX_IDS_PER_REQUEST) {
    const results = await request(ids.slice(offset, offset + MAX_IDS_PER_REQUEST), signal);
    if (!signal.aborted) onBatch(results);
  }
}

export function mergeMemoryStatuses(current: TripMemory[], updates: TripMemory[]): TripMemory[] {
  const byId = new Map(updates.map((update) => [update.id, update]));
  return current.map((memory) => {
    const update = byId.get(memory.id);
    return update && isUnfinishedMemory(memory) && Date.parse(update.updated_at) >= Date.parse(memory.updated_at) ? update : memory;
  });
}

interface RenderPollOptions {
  getIds: () => string[];
  request: (ids: string[], signal: AbortSignal) => Promise<TripMemory[]>;
  onBatch: (memories: TripMemory[]) => void;
  onError: (error: ApiError | null) => void;
}

export function createRenderPollLoop({ getIds, request, onBatch, onError }: RenderPollOptions) {
  const controller = new AbortController();
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let delay = MEMORY_POLL_INTERVAL_MS;

  const run = async () => {
    timer = null;
    if (controller.signal.aborted || inFlight) return;
    const ids = getIds();
    if (ids.length === 0) {
      onError(null);
      return;
    }
    inFlight = true;

    try {
      await pollMemoryBatches(ids, controller.signal, request, onBatch);
      if (controller.signal.aborted) return;
      delay = MEMORY_POLL_INTERVAL_MS;
      onError(null);
    } catch (failure) {
      if (controller.signal.aborted) return;
      const error = normalizeApiError(failure);
      delay = error.kind === 'throttled' ? MAX_BACKOFF_MS : Math.min(delay * 2, MAX_BACKOFF_MS);
      onError(error);
      if (isTripAccessLost(error)) return;
    } finally {
      inFlight = false;
    }

    timer = setTimeout(() => void run(), delay);
  };

  return {
    wake: () => {
      if (timer === null) void run();
    },
    stop: () => {
      controller.abort();
      if (timer !== null) clearTimeout(timer);
    },
  };
}
