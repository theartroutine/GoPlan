import { act, renderHook } from '@testing-library/react-native';
import { AxiosError } from 'axios';
import { useCallback, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { getMemoryStatuses } from '../api';
import { useRenderPolling } from '../hooks/useRenderPolling';
import { MEMORY_POLL_INTERVAL_MS, MEMORY_POLL_LIMIT_MS, mergeMemoryStatuses } from '../renderPolling';
import type { TripMemory } from '../types';

let mockFocused = true;
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => (() => void)) => {
    const { useEffect } = jest.requireActual<typeof import('react')>('react');
    const focused = mockFocused;
    useEffect(() => focused ? callback() : undefined, [callback, focused]);
  },
}));
jest.mock('../api', () => ({ getMemoryStatuses: jest.fn() }));

function makeMemory(id: string, status: string): TripMemory {
  return {
    id, trip_id: 'trip', title: `Memory ${id}`, status, source_mode: 'auto', source_photo_count: 5,
    music: { key: 'track', title: 'Track', artist: 'Artist', license: 'CC BY', license_url: 'https://example.com/license', source_url: '' },
    duration_seconds: status === 'ready' ? 12 : null,
    created_by: { id: 'user', display_name: 'Mai' }, can_manage: true, can_download: status === 'ready',
    share: { enabled: false, url: null }, render_error: status === 'failed' ? { code: 'FAILED', message: 'Could not render.' } : null,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  };
}

const statuses = jest.mocked(getMemoryStatuses);
const listeners = new Set<(state: AppStateStatus) => void>();

function useTestPoll(initial: TripMemory[]) {
  const [memories, setMemories] = useState(initial);
  const onBatch = useCallback((updates: TripMemory[]) => {
    setMemories((current) => mergeMemoryStatuses(current, updates));
  }, []);
  return { memories, ...useRenderPolling('trip', memories, onBatch) };
}

async function transition(state: AppStateStatus) {
  await act(async () => {
    AppState.currentState = state;
    for (const listener of [...listeners]) listener(state);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  mockFocused = true;
  AppState.currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
    listeners.add(listener);
    return { remove: () => { listeners.delete(listener); } };
  });
  statuses.mockReset().mockResolvedValue([]);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('polls only queued and rendering rows and sends no more than ten per request', async () => {
  const pending = Array.from({ length: 12 }, (_, index) => makeMemory(String(index), index % 2 ? 'queued' : 'rendering'));
  const hook = await renderHook(() => useTestPoll([...pending, makeMemory('ready', 'ready'), makeMemory('failed', 'failed'), makeMemory('future', 'new')]));
  expect(statuses.mock.calls.map(([, ids]) => ids)).toEqual([
    pending.slice(0, 10).map(({ id }) => id),
    pending.slice(10).map(({ id }) => id),
  ]);
  await hook.unmount();
});

it('aborts an in-flight request on background, resumes immediately, and stops on blur', async () => {
  statuses.mockImplementationOnce(() => new Promise(() => undefined));
  const hook = await renderHook(() => useTestPoll([makeMemory('1', 'queued')]));
  const originalSignal = statuses.mock.calls[0][2];
  await transition('background');
  expect(originalSignal.aborted).toBe(true);
  await act(async () => { jest.advanceTimersByTime(MEMORY_POLL_INTERVAL_MS * 2); });
  expect(statuses).toHaveBeenCalledTimes(1);

  await transition('active');
  expect(statuses).toHaveBeenCalledTimes(2);
  mockFocused = false;
  await hook.rerender(undefined);
  expect(statuses.mock.calls[1][2].aborted).toBe(true);
  await transition('background');
  await transition('active');
  await act(async () => { jest.advanceTimersByTime(MEMORY_POLL_INTERVAL_MS * 2); });
  expect(statuses).toHaveBeenCalledTimes(2);
  await hook.unmount();
});

it('keeps rows on a polling error, backs off, and applies ready and failed results', async () => {
  const initial = [makeMemory('1', 'queued'), makeMemory('2', 'rendering')];
  const terminal = [makeMemory('1', 'ready'), makeMemory('2', 'failed')];
  statuses.mockRejectedValueOnce(new AxiosError('Network error')).mockResolvedValueOnce(terminal);

  const hook = await renderHook(() => useTestPoll(initial));
  expect(hook.result.current.memories).toEqual(initial);
  expect(hook.result.current.pollError).toContain('Cannot reach the server');
  await act(async () => { jest.advanceTimersByTime(MEMORY_POLL_INTERVAL_MS); });
  expect(statuses).toHaveBeenCalledTimes(1);
  await act(async () => { jest.advanceTimersByTime(MEMORY_POLL_INTERVAL_MS); });
  expect(hook.result.current.memories).toEqual(terminal);
  expect(hook.result.current.pollError).toBeNull();
  await act(async () => { jest.advanceTimersByTime(MEMORY_POLL_INTERVAL_MS); });
  expect(statuses).toHaveBeenCalledTimes(2);
  await hook.unmount();
});

it('stops automatic requests after the observation window and supports a manual reset', async () => {
  const hook = await renderHook(() => useTestPoll([makeMemory('1', 'rendering')]));
  await transition('background');
  await act(async () => { jest.advanceTimersByTime(MEMORY_POLL_LIMIT_MS); });
  await transition('active');
  expect(hook.result.current.pollExpired).toBe(true);
  expect(statuses).toHaveBeenCalledTimes(1);
  await act(async () => { hook.result.current.resetPolling(); });
  expect(statuses).toHaveBeenCalledTimes(2);
  expect(hook.result.current.pollExpired).toBe(false);
  await hook.unmount();
});
