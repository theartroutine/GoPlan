"use client";

import { memo, useMemo } from "react";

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
  onTogglePhoto: (photoId: string) => void;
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

export const MemoryPhotoPicker = memo(function MemoryPhotoPicker({
  disabled = false,
  maxSelectable,
  selectedIds,
  tripId,
  onTogglePhoto,
  timeZone,
}: MemoryPhotoPickerProps) {
  const { items: photos, empty, failure, loading, hasMore, loadingMore, loadPage } = useCursorList(
    (cursor, signal) => bffListTripPhotos(tripId, { cursor, signal, pageSize: 50 }),
    (photo) => photo.id,
    { onError: useTripListAccessCheck() },
  );
  const selectedOrderById = useMemo(
    () => new Map(selectedIds.map((id, index) => [id, index + 1])),
    [selectedIds],
  );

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
          const selectedOrder = selectedOrderById.get(photo.id);
          return (
            <MemoryPhotoOption
              key={photo.id}
              photo={photo}
              tripId={tripId}
              timeZone={timeZone}
              selectedOrder={selectedOrder}
              disabled={disabled || (selectedOrder === undefined && selectedIds.length >= maxSelectable)}
              onTogglePhoto={onTogglePhoto}
            />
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
});

type MemoryPhotoOptionProps = {
  photo: TripPhoto;
  tripId: string;
  timeZone?: string;
  selectedOrder?: number;
  disabled: boolean;
  onTogglePhoto: (photoId: string) => void;
};

const MemoryPhotoOption = memo(function MemoryPhotoOption({
  photo,
  tripId,
  timeZone,
  selectedOrder,
  disabled,
  onTogglePhoto,
}: MemoryPhotoOptionProps) {
  const checked = selectedOrder !== undefined;
  const date = useMemo(
    () => formatPhotoDate(photo.created_at, timeZone),
    [photo.created_at, timeZone],
  );

  return (
    <label
      className={cn(
        "group relative overflow-hidden rounded-md border bg-background text-sm shadow-xs transition",
        "hover:border-foreground/30 hover:shadow-sm",
        "focus-within:ring-[3px] focus-within:ring-ring/50",
        checked && "border-foreground ring-2 ring-foreground/10",
        disabled && "cursor-not-allowed opacity-60",
        !disabled && "cursor-pointer",
      )}
    >
      <input
        type="checkbox"
        aria-label={`${checked ? "Deselect" : "Select"} photo ${photo.id} uploaded by ${photo.uploaded_by.display_name}`}
        checked={checked}
        disabled={disabled}
        onChange={() => onTogglePhoto(photo.id)}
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
          {date}
        </span>
      </span>
    </label>
  );
});
