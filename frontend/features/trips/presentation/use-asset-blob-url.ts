"use client";

import { useEffect, useState } from "react";

import type { PreviewKind } from "@/features/trips/application/preview-queue";
import { useInView } from "@/shared/hooks/use-in-view";
import { useTripPreviews } from "@/features/trips/presentation/trip-previews";

type AssetBlobState = {
  assetKey: string;
  error: unknown | null;
  status: "error" | "ready";
  url: string | null;
};

type UseAssetBlobUrlOptions = {
  assetKey: string | null;
  fetchBlob: (signal: AbortSignal) => Promise<Blob>;
  preview?: PreviewKind;
};

export function useNearViewport() {
  const { ref, inView } = useInView<HTMLSpanElement>({ once: false, rootMargin: "160px 0px" });
  return { ref, near: inView || typeof IntersectionObserver === "undefined" };
}

export function useAssetBlobUrl({
  assetKey,
  fetchBlob,
  preview,
}: UseAssetBlobUrlOptions) {
  const previews = useTripPreviews();
  const [asset, setAsset] = useState<AssetBlobState | null>(null);
  if (asset && asset.assetKey !== assetKey) setAsset(null);

  useEffect(() => {
    if (!assetKey) return;

    let objectUrl: string | null = null;
    const ready = (blob: Blob) => {
      objectUrl = URL.createObjectURL(blob);
      setAsset({ assetKey, error: null, status: "ready", url: objectUrl });
    };
    const failed = (error: unknown) => {
      setAsset({ assetKey, error, status: "error", url: null });
    };
    if (preview && previews) {
      const unsubscribe = previews.subscribe(assetKey, fetchBlob, { ready, failed }, preview);
      return () => {
        unsubscribe();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }

    const controller = new AbortController();
    void fetchBlob(controller.signal)
      .then((blob) => {
        if (!controller.signal.aborted) ready(blob);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          previews?.checkAccess(error);
          failed(error);
        }
      });

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [assetKey, fetchBlob, preview, previews]);

  const currentAsset = asset?.assetKey === assetKey ? asset : null;
  return {
    error: currentAsset?.error ?? null,
    failed: currentAsset?.status === "error",
    loading: Boolean(assetKey) && !currentAsset,
    url: currentAsset?.url ?? null,
  };
}
