"use client";

import { ImageIcon } from "lucide-react";
import { useCallback } from "react";

import type { TripPhoto } from "@/features/trips/domain/photo-types";
import { bffFetchTripPhotoAssetBlob } from "@/features/trips/infrastructure/photos-api";
import { useAssetBlobUrl, useNearViewport } from "@/features/trips/presentation/use-asset-blob-url";
import { Spinner } from "@/shared/ui/spinner";

export function PhotoThumbnail({ tripId, photo, alt, className }: {
  tripId: string;
  photo: TripPhoto;
  alt: string;
  className: string;
}) {
  const { ref, near } = useNearViewport();
  const fetchBlob = useCallback(
    (signal: AbortSignal) => bffFetchTripPhotoAssetBlob(tripId, photo.id, "thumbnail", { signal }),
    [tripId, photo.id],
  );
  const { url, failed } = useAssetBlobUrl({
    assetKey: near ? `${tripId}:${photo.id}:thumbnail` : null,
    fetchBlob,
    preview: "thumbnail",
  });

  return (
    <span ref={ref} className="flex h-full w-full items-center justify-center text-muted-foreground">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- Authenticated Blob URL.
        <img alt={alt} src={url} width={photo.thumbnail_width} height={photo.thumbnail_height} className={className} />
      ) : failed ? <ImageIcon className="size-6" /> : near ? <Spinner /> : null}
    </span>
  );
}
