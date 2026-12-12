import { apiClient } from '@/shared/api/client';
import { toCursorPage, type CursorPage, type CursorPaginatedResponse } from '@/shared/api/pagination';
import type { CreateMemoryInput, MemoryPhotoLimits, MemoryShare, TripMemory } from './types';

function memoriesPath(tripId: string): string {
  return `/trips/${encodeURIComponent(tripId)}/memories`;
}

function memoryPath(tripId: string, memoryId: string): string {
  return `${memoriesPath(tripId)}/${encodeURIComponent(memoryId)}`;
}

export function memoryAssetPath(
  tripId: string,
  memoryId: string,
  variant: 'poster' | 'video' | 'download',
): string {
  return `${memoryPath(tripId, memoryId)}/${variant}`;
}

export async function listMemories(
  tripId: string,
  cursor: string | null,
  signal: AbortSignal,
): Promise<CursorPage<TripMemory>> {
  const { data } = await apiClient.get<CursorPaginatedResponse<TripMemory>>(memoriesPath(tripId), {
    params: cursor ? { cursor } : undefined,
    signal,
  });
  return toCursorPage(data);
}

export async function getMemoryPhotoLimits(tripId: string, signal: AbortSignal): Promise<MemoryPhotoLimits> {
  const { data } = await apiClient.get<{ photo_limits: MemoryPhotoLimits }>(
    `${memoriesPath(tripId)}/create-options`,
    { signal },
  );
  return data.photo_limits;
}

export async function createMemory(
  tripId: string,
  input: CreateMemoryInput,
  signal: AbortSignal,
): Promise<TripMemory> {
  const { data } = await apiClient.post<{ memory: TripMemory }>(memoriesPath(tripId), input, { signal });
  return data.memory;
}

export async function getMemoryStatuses(
  tripId: string,
  ids: string[],
  signal: AbortSignal,
): Promise<TripMemory[]> {
  const query = ids.map((id) => `ids=${encodeURIComponent(id)}`).join('&');
  const { data } = await apiClient.get<{ results: TripMemory[] }>(
    `${memoriesPath(tripId)}/status?${query}`,
    { signal },
  );
  return data.results;
}

export async function getMemory(tripId: string, memoryId: string, signal: AbortSignal): Promise<TripMemory> {
  const { data } = await apiClient.get<{ memory: TripMemory }>(memoryPath(tripId, memoryId), { signal });
  return data.memory;
}

export async function renameMemory(tripId: string, memoryId: string, title: string, signal: AbortSignal): Promise<TripMemory> {
  const { data } = await apiClient.patch<{ memory: TripMemory }>(
    memoryPath(tripId, memoryId),
    { title },
    { signal },
  );
  return data.memory;
}

export async function deleteMemory(tripId: string, memoryId: string, signal: AbortSignal): Promise<void> {
  await apiClient.delete(memoryPath(tripId, memoryId), { signal });
}

export async function setMemoryShare(
  tripId: string,
  memoryId: string,
  enabled: boolean,
  signal: AbortSignal,
): Promise<MemoryShare> {
  const path = `${memoryPath(tripId, memoryId)}/share-link`;
  const { data } = enabled
    ? await apiClient.post<{ share: MemoryShare }>(path, undefined, { signal })
    : await apiClient.delete<{ share: MemoryShare }>(path, { signal });
  return data.share;
}
