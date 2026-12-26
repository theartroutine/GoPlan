"use client";

import { Check, CheckSquare, Download } from "lucide-react";
import { memo } from "react";

import type { TripPhoto } from "@/features/trips/domain/photo-types";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/shared/ui/context-menu";
import { PhotoThumbnail } from "@/features/trips/presentation/photo-thumbnail";
import { cn } from "@/shared/lib/utils";

function photoAlt(photo: TripPhoto): string {
  return `Photo uploaded by ${photo.uploaded_by.display_name}`;
}

function photoDescription(photo: TripPhoto): string {
  return `photo uploaded by ${photo.uploaded_by.display_name}`;
}

export type PhotoGridProps = {
  photos: TripPhoto[];
  tripId: string;
  selectionMode: boolean;
  selectedIds: ReadonlySet<string>;
  onOpen: (photo: TripPhoto) => void;
  onToggleSelect: (photo: TripPhoto) => void;
  onRequestDownload: (photo: TripPhoto) => void;
  onEnterSelection: (photo: TripPhoto) => void;
};

type PhotoTileProps = Omit<PhotoGridProps, "photos" | "selectedIds"> & {
  photo: TripPhoto;
  index: number;
  selected: boolean;
};

const PhotoTile = memo(function PhotoTile({
  photo,
  index,
  tripId,
  selectionMode,
  selected,
  onOpen,
  onToggleSelect,
  onRequestDownload,
  onEnterSelection,
}: PhotoTileProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          aria-label={
            selectionMode
              ? `${selected ? "Deselect" : "Select"} ${photoDescription(photo)}, ${index + 1}`
              : `Open ${photoDescription(photo)}, ${index + 1}`
          }
          aria-pressed={selectionMode ? selected : undefined}
          onClick={() =>
            selectionMode ? onToggleSelect(photo) : onOpen(photo)
          }
          className="group relative block aspect-square w-full rounded-lg overflow-hidden bg-muted outline-none transition-opacity hover:opacity-90 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <PhotoThumbnail
            tripId={tripId}
            photo={photo}
            alt={photoAlt(photo)}
            className="h-full w-full object-cover"
          />

          {selectionMode ? (
            <>
              {selected ? (
                <span className="pointer-events-none absolute inset-0 bg-primary/15 ring-2 ring-inset ring-primary" />
              ) : null}
              <span
                className={cn(
                  "pointer-events-none absolute left-1.5 top-1.5 flex size-5 items-center justify-center rounded-full border-2",
                  selected
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-white/80 bg-black/30",
                )}
              >
                {selected ? <Check className="size-3.5" /> : null}
              </span>
            </>
          ) : null}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => onRequestDownload(photo)}>
          <Download />
          Download
        </ContextMenuItem>
        {!selectionMode ? (
          <ContextMenuItem onSelect={() => onEnterSelection(photo)}>
            <CheckSquare />
            Select
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
});

export function PhotoGrid({ photos, selectedIds, ...tileProps }: PhotoGridProps) {
  return (
    <div className="grid grid-cols-3 gap-1 sm:gap-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7">
      {photos.map((photo, index) => (
        <PhotoTile
          key={photo.id}
          {...tileProps}
          photo={photo}
          index={index}
          selected={selectedIds.has(photo.id)}
        />
      ))}
    </div>
  );
}
