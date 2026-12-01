import * as MediaLibrary from 'expo-media-library';
import { hasPhotoSaveCommitHeadroom, hasPhotoSaveWriteReserve } from '@/features/photos/photoSave';
import { captureAuthTicket, isAuthTicketCurrent } from '@/shared/api/authSessionLifecycle';
import { fetchProtectedResponse } from '@/shared/media/fetchProtectedAsset';
import {
  createSessionClosedError,
  linkAbortSignals,
  trackPrivateRequest,
} from '@/shared/media/privateMediaLifecycle';
import {
  photoSaveTempCoordinator as store,
  type PhotoCommitFence,
  type PhotoSaveStoreTicket,
  type PhotoSaveTempFile,
} from '@/shared/media/photoSaveTempStore';
import { ProtectedAssetError } from '@/shared/media/protectedAssetTypes';
import { memoryAssetPath } from './api';

const OUT_OF_SPACE = 'There is not enough free space to save this video.';

interface SaveMemoryOptions {
  tripId: string;
  memoryId: string;
  signal: AbortSignal;
  onProgress: (received: number, total: number | null) => void;
  onSaving: () => void;
}

interface StagedVideo {
  file: PhotoSaveTempFile | null;
}

function invalidVideo(): ProtectedAssetError {
  return new ProtectedAssetError('invalidContent', 'The downloaded video is incomplete or unreadable.');
}

async function stageVideo(
  options: SaveMemoryOptions,
  ticket: PhotoSaveStoreTicket,
  staged: StagedVideo,
  signal: AbortSignal,
): Promise<{ uri: string; bytes: number }> {
  const response = await fetchProtectedResponse({
    path: memoryAssetPath(options.tripId, options.memoryId, 'download'),
    signal,
  });
  const body = response.body;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const cancelReader = () => { void reader?.cancel().catch(() => undefined); };
  try {
    const rawLength = response.headers.get('content-length');
    const total = rawLength === null ? null : Number(rawLength);
    if (
      response.status !== 200 || !body || response.headers.get('content-type')?.split(';')[0] !== 'video/mp4' ||
      (total !== null && (!Number.isSafeInteger(total) || total <= 0))
    ) throw invalidVideo();

    if (total !== null && !hasPhotoSaveCommitHeadroom(store.availableBytes(), total * 2)) {
      throw new ProtectedAssetError('request', OUT_OF_SPACE);
    }
    if (signal.aborted) throw createSessionClosedError();
    const file = await store.createCurrent('.mp4', ticket);
    staged.file = file;
    if (signal.aborted) throw createSessionClosedError();
    reader = body.getReader();
    signal.addEventListener('abort', cancelReader, { once: true });

    let received = 0;
    options.onProgress(received, total);
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw createSessionClosedError();
      if (done) break;
      if (total !== null && received + value.byteLength > total) throw invalidVideo();
      if (!hasPhotoSaveWriteReserve(store.availableBytes(), value.byteLength)) {
        throw new ProtectedAssetError('request', OUT_OF_SPACE);
      }
      await file.sink.write(value);
      received += value.byteLength;
      if (signal.aborted) throw createSessionClosedError();
      options.onProgress(received, total);
    }

    if (received <= 0 || (total !== null && received !== total)) throw invalidVideo();
    await file.sink.close();
    return { uri: file.uri, bytes: received };
  } catch (error) {
    await (reader ? reader.cancel() : body?.cancel())?.catch(() => undefined);
    throw error;
  } finally {
    signal.removeEventListener('abort', cancelReader);
  }
}

export async function saveMemoryVideo(options: SaveMemoryOptions): Promise<void> {
  const auth = captureAuthTicket();
  const ticket = store.captureTicket();
  if (!auth || !ticket || auth.sessionGeneration !== ticket.authGeneration) throw createSessionClosedError();

  const run = await store.beginRun(ticket);
  const linked = linkAbortSignals([options.signal, run.signal]);
  const staged: StagedVideo = { file: null };
  let fence: PhotoCommitFence | null = null;
  const assertOpen = () => {
    if (linked.signal.aborted || !isAuthTicketCurrent(auth)) throw createSessionClosedError();
  };

  try {
    assertOpen();
    const permission = await MediaLibrary.requestPermissionsAsync(true, ['video']);
    assertOpen();
    if (!permission.granted) {
      throw new ProtectedAssetError('forbidden', 'Allow GoPlan to add videos in Settings to save to Photos.');
    }

    const { uri, bytes } = await trackPrivateRequest(linked.signal, (signal) => stageVideo(options, ticket, staged, signal));
    const stat = await store.stat(uri);
    if (stat?.bytes !== bytes) throw invalidVideo();
    if (!hasPhotoSaveCommitHeadroom(store.availableBytes(), bytes)) {
      throw new ProtectedAssetError('request', OUT_OF_SPACE);
    }

    assertOpen();
    options.onSaving();
    assertOpen();
    fence = store.beginCommit(uri, ticket);
    await MediaLibrary.Asset.create(uri);
  } finally {
    linked.dispose();
    try {
      if (fence) await fence.settleAndDiscard();
      else await staged.file?.discard();
    } finally {
      run.release();
    }
  }
}
