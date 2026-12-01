import type { VideoSourceObject } from 'expo-video';
import { getApiBaseUrl } from '@/shared/api/base-url';
import { getAccessToken } from '@/shared/api/token-store';
import { fetchProtectedResponse } from '@/shared/media/fetchProtectedAsset';
import { createSessionClosedError, getPrivateMediaEpoch, isPrivateMediaSessionOpen } from '@/shared/media/privateMediaLifecycle';
import { ProtectedAssetError } from '@/shared/media/protectedAssetTypes';
import { memoryAssetPath } from './api';

export async function preparePlayback(tripId: string, memoryId: string, signal: AbortSignal): Promise<VideoSourceObject> {
  const epoch = getPrivateMediaEpoch();
  const path = memoryAssetPath(tripId, memoryId, 'video');
  // AVPlayer reports a generic load error for HTTP failures. Check access and let
  // the shared transport refresh an expired token before giving AVPlayer a source.
  const response = await fetchProtectedResponse({ path, headers: { Range: 'bytes=0-0' }, signal });
  await response.body?.cancel().catch(() => undefined);

  if (signal.aborted || !isPrivateMediaSessionOpen() || epoch !== getPrivateMediaEpoch()) {
    throw createSessionClosedError();
  }
  if (response.headers.get('content-type')?.split(';')[0] !== 'video/mp4') {
    throw new ProtectedAssetError('invalidContent', 'The video could not be loaded.');
  }
  const token = getAccessToken();
  if (!token) throw new ProtectedAssetError('auth', 'Your session has expired. Sign in again.');
  return {
    uri: `${getApiBaseUrl()}${path}`,
    headers: { Authorization: `Bearer ${token}` },
    contentType: 'progressive',
    useCaching: false,
  };
}
