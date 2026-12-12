import { apiClient } from '@/shared/api/client';
import { getMemory, getMemoryStatuses, renameMemory, setMemoryShare } from '../api';

const originalAdapter = apiClient.defaults.adapter;

afterEach(() => {
  apiClient.defaults.adapter = originalAdapter;
});

it('uses repeated status IDs and unwraps detail, rename and share payloads', async () => {
  const memory = { title: 'Renamed' };
  const share = { enabled: true, url: 'https://example.com/memories/public' };
  const calls: { method?: string; url?: string; data?: string }[] = [];
  apiClient.defaults.adapter = async (config) => {
    calls.push({ method: config.method, url: config.url, data: config.data });
    const path = config.url ?? '';
    const data = path.includes('/status?') ? { results: [memory] }
      : path.endsWith('/share-link') ? { share }
        : { memory };
    return { data, status: 200, statusText: 'OK', headers: {}, config };
  };
  const { signal } = new AbortController();
  expect(await getMemoryStatuses('trip', ['a', 'b'], signal)).toEqual([memory]);
  expect(await getMemory('trip', 'a', signal)).toEqual(memory);
  expect(await renameMemory('trip', 'a', 'Renamed', signal)).toEqual(memory);
  expect(await setMemoryShare('trip', 'a', true, signal)).toEqual(share);
  expect(await setMemoryShare('trip', 'a', false, signal)).toEqual(share);
  expect(calls).toEqual([
    { method: 'get', url: '/trips/trip/memories/status?ids=a&ids=b' },
    { method: 'get', url: '/trips/trip/memories/a' },
    { method: 'patch', url: '/trips/trip/memories/a', data: '{"title":"Renamed"}' },
    { method: 'post', url: '/trips/trip/memories/a/share-link' },
    { method: 'delete', url: '/trips/trip/memories/a/share-link' },
  ]);
});
