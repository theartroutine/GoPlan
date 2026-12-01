import * as MediaLibrary from 'expo-media-library';
import {
  __resetAuthSessionLifecycleForTests,
  activateAuthSession,
  beginAuthSessionOpening,
  publishAuthPair,
} from '@/shared/api/authSessionLifecycle';
import { fetchProtectedResponse } from '@/shared/media/fetchProtectedAsset';
import { photoSaveTempCoordinator } from '@/shared/media/photoSaveTempStore';
import { __resetPrivateMediaLifecycleForTests, startPrivateMediaSession } from '@/shared/media/privateMediaLifecycle';
import { nativePhotoSaveFileStore } from '@/shared/media/protectedTransport';
import { bytes, createFakeFileStore, createFakeResponse } from '@test/fakeProtectedTransport';
import { preparePlayback } from '../playback';
import { saveMemoryVideo } from '../saveMemoryVideo';

jest.mock('@/shared/media/fetchProtectedAsset', () => ({ fetchProtectedResponse: jest.fn() }));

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
  jest.mocked(fetchProtectedResponse).mockResolvedValueOnce(probe.response);
  const { signal } = new AbortController();

  expect(await preparePlayback('trip', 'memory', signal)).toEqual({
    uri: 'http://testserver:8000/api/trips/trip/memories/memory/video',
    headers: { Authorization: 'Bearer current-token' },
    contentType: 'progressive',
    useCaching: false,
  });
  expect(fetchProtectedResponse).toHaveBeenCalledWith({ path: '/trips/trip/memories/memory/video', headers: { Range: 'bytes=0-0' }, signal });
  expect(probe.cancelled()).toBe(true);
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
  jest.mocked(fetchProtectedResponse).mockResolvedValueOnce(video.response);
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
  jest.mocked(fetchProtectedResponse).mockResolvedValueOnce(video.response);
  const onProgress = jest.fn((received: number) => { if (received > 0) controller.abort(); });

  await expect(saveMemoryVideo({
    tripId: 'trip', memoryId: 'memory', signal: controller.signal, onProgress, onSaving: jest.fn(),
  })).rejects.toMatchObject({ kind: 'cancelled' });
  expect(video.cancelled()).toBe(true);
  expect(MediaLibrary.Asset.create).not.toHaveBeenCalled();
  expect(store.contents().size).toBe(0);
});
