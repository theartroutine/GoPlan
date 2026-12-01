import { useEffect, useRef, useState } from 'react';
import { PhotoSaveTempStoreError } from '@/shared/media/photoSaveTempStore';
import { isProtectedAssetError } from '@/shared/media/protectedAssetTypes';
import { saveMemoryVideo } from '../saveMemoryVideo';

type DownloadState =
  | { stage: 'starting' }
  | { stage: 'saving' }
  | { stage: 'saved' }
  | { stage: 'cancelling' }
  | { stage: 'downloading'; received: number; total: number | null }
  | { stage: 'error'; message: string };

export function useMemoryDownload(tripId: string, memoryId: string) {
  const [download, setDownload] = useState<DownloadState | null>(null);
  const attempt = useRef<{ controller: AbortController; saving: boolean } | null>(null);
  useEffect(() => () => attempt.current?.controller.abort(), []);

  const start = async () => {
    if (attempt.current) return;
    const controller = new AbortController();
    const run = { controller, saving: false };
    attempt.current = run;
    setDownload({ stage: 'starting' });
    try {
      await saveMemoryVideo({
        tripId,
        memoryId,
        signal: controller.signal,
        onProgress: (received, total) => setDownload({ stage: 'downloading', received, total }),
        onSaving: () => {
          run.saving = true;
          setDownload({ stage: 'saving' });
        },
      });
      if (!controller.signal.aborted) setDownload({ stage: 'saved' });
    } catch (error) {
      if (controller.signal.aborted) return;
      if ((isProtectedAssetError(error) || error instanceof PhotoSaveTempStoreError) && error.kind === 'cancelled') {
        setDownload(null);
      } else {
        const message = isProtectedAssetError(error) || error instanceof PhotoSaveTempStoreError
          ? error.message : 'The video could not be saved to Photos. Try again.';
        setDownload({ stage: 'error', message });
      }
    } finally {
      attempt.current = null;
      if (controller.signal.aborted) {
        setDownload((current) => current?.stage === 'cancelling' ? null : current);
      }
    }
  };

  return {
    download,
    start,
    cancel: () => {
      if (!attempt.current || attempt.current.saving) return;
      attempt.current.controller.abort();
      setDownload({ stage: 'cancelling' });
    },
  };
}
