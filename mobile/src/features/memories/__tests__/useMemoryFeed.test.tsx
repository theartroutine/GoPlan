import { act, renderHook } from '@testing-library/react-native';
import { AxiosError } from 'axios';
import { AppState } from 'react-native';
import { invalidateProtectedAssets } from '@/shared/media/protectedAssetStore';
import { listMemories } from '../api';
import { useMemoryFeed } from '../hooks/useMemoryFeed';
import type { TripMemory } from '../types';

jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => (() => void)) => {
    const { useEffect } = jest.requireActual<typeof import('react')>('react');
    useEffect(callback, [callback]);
  },
}));
jest.mock('../api', () => ({ listMemories: jest.fn() }));
jest.mock('@/shared/media/protectedAssetStore', () => ({ invalidateProtectedAssets: jest.fn(async () => undefined) }));

const list = jest.mocked(listMemories);

function memory(id: string): TripMemory {
  return {
    id, trip_id: 'trip', title: `Memory ${id}`, status: 'ready', source_mode: 'auto', source_photo_count: 5,
    music: { key: '', title: '', artist: '', license: '', license_url: '', source_url: '' },
    duration_seconds: 20, created_by: { id: 'user', display_name: 'Mai' }, can_manage: true, can_download: true,
    share: { enabled: false, url: null }, render_error: null,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  };
}

beforeEach(() => {
  AppState.currentState = 'active';
  list.mockReset();
});

it('reconciles the pages already visible when returning from a memory detail', async () => {
  list
    .mockResolvedValueOnce({ items: [memory('a')], nextCursor: 'before' })
    .mockResolvedValueOnce({ items: [memory('b')], nextCursor: 'third' })
    .mockResolvedValueOnce({ items: [memory('new')], nextCursor: 'after' })
    .mockResolvedValueOnce({ items: [memory('a'), memory('b')], nextCursor: 'third-updated' })
    .mockResolvedValueOnce({ items: [memory('c')], nextCursor: null });
  const hook = await renderHook(({ visible }: { visible: boolean }) => useMemoryFeed('trip', visible), { initialProps: { visible: true } });

  await act(async () => { hook.result.current.loadMore(); });
  await hook.rerender({ visible: false });
  await hook.rerender({ visible: true });
  expect(hook.result.current.memories.map(({ id }) => id)).toEqual(['new', 'a', 'b']);
  expect(list.mock.calls.map(([, cursor]) => cursor)).toEqual([null, 'before', null, 'after']);

  await act(async () => { hook.result.current.loadMore(); });
  expect(list.mock.calls[4][1]).toBe('third-updated');
  expect(hook.result.current.memories.map(({ id }) => id)).toEqual(['new', 'a', 'b', 'c']);
});

it('preserves existing data on a temporary error and drops it when Django confirms trip access was lost', async () => {
  list
    .mockResolvedValueOnce({ items: [memory('a')], nextCursor: 'next' })
    .mockRejectedValueOnce(new AxiosError('Network offline'))
    .mockRejectedValueOnce(Object.assign(new AxiosError(), {
      response: { status: 404, data: { error_code: 'TRIP_NOT_FOUND', detail: 'Trip not found.' } },
    }));
  const hook = await renderHook(() => useMemoryFeed('trip', true));
  await act(async () => { hook.result.current.refresh(); });
  expect(hook.result.current.memories).toHaveLength(1);
  expect(hook.result.current.hasMore).toBe(true);

  await act(async () => { hook.result.current.refresh(); });
  expect(hook.result.current.memories).toEqual([]);
  expect(hook.result.current.hasMore).toBe(false);
  expect(hook.result.current.error?.message).toBe('Trip not found.');
  expect(invalidateProtectedAssets).toHaveBeenCalledWith('trip-memory:trip:');
});
