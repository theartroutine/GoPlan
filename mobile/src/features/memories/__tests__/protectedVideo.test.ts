import * as MediaLibrary from 'expo-media-library';
import {
  __resetAuthSessionLifecycleForTests,
  activateAuthSession,
  beginAuthSessionOpening,
  captureAuthTicket,
  publishAuthPair,
} from '@/shared/api/authSessionLifecycle';
import { refreshTokens } from '@/shared/api/refresh';
import {
  __resetProtectedAssetStoreForTests,
  acquireProtectedAsset,
  invalidateProtectedAsset,
  invalidateProtectedAssets,
} from '@/shared/media/protectedAssetStore';
import { photoSaveTempCoordinator } from '@/shared/media/photoSaveTempStore';
import { __resetPrivateMediaLifecycleForTests, startPrivateMediaSession } from '@/shared/media/privateMediaLifecycle';
import { nativePhotoSaveFileStore, nativeProtectedTransport } from '@/shared/media/protectedTransport';
import { bytes, createFakeFileStore, createFakeResponse, createFakeTransport, imageResponse, jsonErrorResponse } from '@test/fakeProtectedTransport';
import { memoryPosterGroup, memoryPosterKey } from '../posterCache';
import { preparePlayback } from '../playback';
import { saveMemoryVideo } from '../saveMemoryVideo';

jest.mock('@/shared/api/refresh', () => ({ refreshTokens: jest.fn() }));

beforeEach(async () => {
  jest.clearAllMocks();
  __resetAuthSessionLifecycleForTests();
  __resetPrivateMediaLifecycleForTests();
  const auth = await beginAuthSessionOpening();
  publishAuthPair(auth, { access: 'current-token', refresh: 'refresh-token' });
  activateAuthSession(auth);
  await startPrivateMediaSession();
  photoSaveTempCoordinator.suspend('signOut');
  photoSaveTempCoordinator.activateSession(auth.sessionGeneration, true);
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('uses a range preflight and passes the latest token in the player header only', async () => {
  const probe = createFakeResponse({ status: 206, headers: { 'content-type': 'video/mp4' }, chunks: [bytes(1)] });
  const fetch = jest.spyOn(nativeProtectedTransport, 'fetch').mockResolvedValueOnce(probe.response);
  const { signal } = new AbortController();

  expect(await preparePlayback('trip', 'memory', signal)).toEqual({
    uri: 'http://testserver:8000/api/trips/trip/memories/memory/video',
    headers: { Authorization: 'Bearer current-token' },
    contentType: 'progressive',
    useCaching: false,
  });
  expect(fetch).toHaveBeenCalledWith(
    'http://testserver:8000/api/trips/trip/memories/memory/video',
    expect.objectContaining({ headers: { Range: 'bytes=0-0', Authorization: 'Bearer current-token' } }),
  );
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
});

it('hands the player a fresh header when a request finds an expired credential', async () => {
  const auth = captureAuthTicket();
  if (!auth) throw new Error('Expected a signed-in fixture.');
  const expired = jsonErrorResponse(401, { detail: 'Token expired.' });
  const probe = createFakeResponse({ status: 206, headers: { 'content-type': 'video/mp4' }, chunks: [bytes(1)] });
  const fetch = jest.spyOn(nativeProtectedTransport, 'fetch')
    .mockResolvedValueOnce(expired.response)
    .mockResolvedValueOnce(probe.response);
  jest.mocked(refreshTokens).mockImplementationOnce(async () => {
    publishAuthPair(auth, { access: 'renewed-token', refresh: 'renewed-refresh' });
    return 'renewed-token';
  });

  const source = await preparePlayback('trip', 'memory', new AbortController().signal);
  expect(fetch.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual([
    'Bearer current-token', 'Bearer renewed-token',
  ]);
  expect(source.headers?.Authorization).toBe('Bearer renewed-token');
});

function installStagingFileStore() {
  const store = createFakeFileStore();
  jest.spyOn(nativePhotoSaveFileStore, 'createSink').mockImplementation(store.createSink);
  jest.spyOn(nativePhotoSaveFileStore, 'stat').mockImplementation(store.stat);
  jest.spyOn(nativePhotoSaveFileStore, 'discard').mockImplementation(store.discard);
  jest.spyOn(nativePhotoSaveFileStore, 'availableBytes').mockImplementation(store.availableBytes);
  return store;
}

it('streams a complete MP4 into a staged file, reports bytes and hands the file to Photos', async () => {
  const store = installStagingFileStore();
  const video = createFakeResponse({
    status: 200, headers: { 'content-type': 'video/mp4', 'content-length': '5' }, chunks: [bytes(2), bytes(3)],
  });
  jest.spyOn(nativeProtectedTransport, 'fetch').mockResolvedValueOnce(video.response);
  const onProgress = jest.fn();

  await saveMemoryVideo({ tripId: 'trip', memoryId: 'memory', signal: new AbortController().signal, onProgress, onSaving: jest.fn() });
  expect(onProgress.mock.calls).toEqual([[0, 5], [2, 5], [5, 5]]);
  expect(MediaLibrary.Asset.create).toHaveBeenCalledWith(expect.stringMatching(/\.mp4$/));
  expect(store.contents().size).toBe(0);
});

it('cancels the stream and discards the partial MP4 before calling Photos', async () => {
  const store = installStagingFileStore();
  const controller = new AbortController();
  const video = createFakeResponse({
    status: 200, headers: { 'content-type': 'video/mp4', 'content-length': '5' }, chunks: [bytes(2), bytes(3)],
  });
  const fetch = jest.spyOn(nativeProtectedTransport, 'fetch').mockResolvedValueOnce(video.response);
  const onProgress = jest.fn((received: number) => {
    if (received > 0) {
      controller.abort();
      expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
    }
  });

  await expect(saveMemoryVideo({
    tripId: 'trip', memoryId: 'memory', signal: controller.signal, onProgress, onSaving: jest.fn(),
  })).rejects.toMatchObject({ kind: 'cancelled' });
  expect(video.cancelled()).toBe(true);
  expect(MediaLibrary.Asset.create).not.toHaveBeenCalled();
  expect(store.contents().size).toBe(0);
});


it('invalidates a deleted memory poster by key and every poster from a revoked trip by group', async () => {
  __resetProtectedAssetStoreForTests();
  const transport = createFakeTransport(() => imageResponse([bytes(8)]).response);
  const stage = (tripId: string, memoryId: string) => acquireProtectedAsset({
    assetKey: memoryPosterKey(tripId, memoryId),
    invalidationPrefix: memoryPosterGroup(tripId),
    path: `/trips/${tripId}/memories/${memoryId}/poster`,
    variant: { name: 'memory-poster', bucket: 'medium', maxBytes: 1024 },
    transport,
  });

  const deleted = await stage('trip', 'deleted');
  const remaining = await stage('trip', 'remaining');
  const other = await stage('other-trip', 'memory');

  await invalidateProtectedAsset(memoryPosterKey('trip', 'deleted'));
  expect(await transport.files.exists(deleted.uri)).toBe(false);
  expect(await transport.files.exists(remaining.uri)).toBe(true);

  await invalidateProtectedAssets(memoryPosterGroup('trip'));
  expect(await transport.files.exists(remaining.uri)).toBe(false);
  expect(await transport.files.exists(other.uri)).toBe(true);
});
