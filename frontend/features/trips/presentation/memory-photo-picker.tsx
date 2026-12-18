"use client";

import { useMemo } from "react";

import type { TripPhoto } from "@/features/trips/domain/photo-types";
import { bffListTripPhotos } from "@/features/trips/infrastructure/photos-api";
import { PhotoThumbnail } from "@/features/trips/presentation/photo-thumbnail";
import { useTripListAccessCheck } from "@/features/trips/presentation/trip-previews";
import { useCursorList } from "@/shared/hooks/use-cursor-list";
import { cn } from "@/shared/lib/utils";
import { ListReadError, LoadMore } from "@/shared/ui/list-read-state";
import { Spinner } from "@/shared/ui/spinner";
import { formatTripInstant } from "@/shared/utils/zoned-time";

type MemoryPhotoPickerProps = {
  disabled?: boolean;
  maxSelectable: number;
  selectedIds: string[];
  tripId: string;
  onSelectionChange: (ids: string[]) => void;
  /** Trip IANA zone for upload dates. */
  timeZone?: string;
};

const LOAD_ERROR = "Could not load trip photos.";

function photoAlt(photo: TripPhoto): string {
  return `Trip photo uploaded by ${photo.uploaded_by.display_name}`;
}

function formatPhotoDate(value: string, timeZone?: string): string {
  return formatTripInstant(value, { day: "numeric", month: "short" }, timeZone, "en") ?? "Uploaded photo";
}

export function MemoryPhotoPicker({
  disabled = false,
  maxSelectable,
  selectedIds,
  tripId,
  onSelectionChange,
  timeZone,
}: MemoryPhotoPickerProps) {
  const { items: photos, empty, failure, loading, hasMore, loadingMore, loadPage } = useCursorList(
    (cursor, signal) => bffListTripPhotos(tripId, { cursor, signal, pageSize: 50 }),
    (photo) => photo.id,
    { onError: useTripListAccessCheck() },
  );
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedOrderById = useMemo(
    () => new Map(selectedIds.map((id, index) => [id, index + 1])),
    [selectedIds],
  );

  function togglePhoto(photoId: string) {
    if (disabled) return;
    if (selectedIdSet.has(photoId)) {
      onSelectionChange(selectedIds.filter((id) => id !== photoId));
      return;
    }
    if (selectedIds.length >= maxSelectable) return;
    onSelectionChange([...selectedIds, photoId]);
  }

  if (loading) {
    return (
      <div className="flex justify-center py-8">
        <Spinner />
      </div>
    );
  }

  if (empty) {
    return (
      <div role="status" className="rounded-md border border-dashed bg-muted/20 px-4 py-6 text-center text-sm text-muted-foreground">
        No photos available. Add photos in Photos first.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid empty:hidden grid-cols-3 gap-2 sm:grid-cols-5">
        {photos.map((photo) => {
          const checked = selectedIdSet.has(photo.id);
          const selectedOrder = selectedOrderById.get(photo.id);
          const selectionDisabled = disabled || (!checked && selectedIds.length >= maxSelectable);
          return (
            <label
              key={photo.id}
              className={cn(
                "group relative overflow-hidden rounded-md border bg-background text-sm shadow-xs transition",
                "hover:border-foreground/30 hover:shadow-sm",
                "focus-within:ring-[3px] focus-within:ring-ring/50",
                checked && "border-foreground ring-2 ring-foreground/10",
                selectionDisabled && "cursor-not-allowed opacity-60",
                !selectionDisabled && "cursor-pointer",
              )}
            >
              <input
                type="checkbox"
                aria-label={`${checked ? "Deselect" : "Select"} photo ${photo.id} uploaded by ${photo.uploaded_by.display_name}`}
                checked={checked}
                disabled={selectionDisabled}
                onChange={() => togglePhoto(photo.id)}
                className="sr-only"
              />
              <span className="relative block aspect-square overflow-hidden bg-muted">
                <PhotoThumbnail
                  tripId={tripId}
                  photo={photo}
                  alt={photoAlt(photo)}
                  className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                />
                <span
                  className={cn(
                    "absolute inset-0 bg-black/0 transition-colors group-hover:bg-black/10",
                    checked && "bg-black/20 group-hover:bg-black/20",
                  )}
                />
                <span
                  className={cn(
                    "absolute left-2 top-2 flex size-6 items-center justify-center rounded-full border text-xs font-semibold shadow-sm",
                    checked
                      ? "border-foreground bg-foreground text-background"
                      : "border-border bg-background/90 text-transparent",
                  )}
                >
                  {selectedOrder}
                </span>
              </span>
              <span className="block min-w-0 px-1.5 py-1.5">
                <span className="block truncate text-xs font-medium">
                  {photo.uploaded_by.display_name}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {formatPhotoDate(photo.created_at, timeZone)}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {failure ? (
        <ListReadError
          failure={failure}
          message={hasMore ? "Could not load more photos." : LOAD_ERROR}
          retry={loadPage}
        />
      ) : hasMore && (
        <LoadMore disabled={disabled} loading={loadingMore} onClick={loadPage} label="Load more photos" />
      )}
    </div>
  );
}
