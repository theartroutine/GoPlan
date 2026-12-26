"use client";

import { CheckSquare, ImageIcon, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { TripPhoto } from "@/features/trips/domain/photo-types";
import { useAuth } from "@/features/auth/application/auth-context";
import { getTripPhotoErrorMessage } from "@/features/trips/domain/photo-errors";
import {
  bffDeleteTripPhoto,
  bffDownloadTripPhoto,
  bffDownloadTripPhotosZip,
  bffFetchTripPhotoAssetBlob,
  bffListTripPhotos,
} from "@/features/trips/infrastructure/photos-api";
import { triggerBrowserDownload } from "@/features/trips/infrastructure/download-file";
import { PhotoGrid } from "@/features/trips/presentation/photo-grid";
import { PhotoLightbox } from "@/features/trips/presentation/photo-lightbox";
import { PhotoSelectionBar } from "@/features/trips/presentation/photo-selection-bar";
import { calculateInitialPhotoPageSizeFromElement } from "@/features/trips/presentation/photo-page-size";
import { useTripContext } from "@/features/trips/presentation/trip-context";
import { useAssetBlobUrl } from "@/features/trips/presentation/use-asset-blob-url";
import { useTripListAccessCheck, useTripPreviews } from "@/features/trips/presentation/trip-previews";
import { PhotoUpload } from "@/features/trips/presentation/photo-upload";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { useCursorList } from "@/shared/hooks/use-cursor-list";
import { ListReadError, LoadMore } from "@/shared/ui/list-read-state";
import { Button } from "@/shared/ui/button";
import { Spinner } from "@/shared/ui/spinner";

const LOAD_ERROR = "Could not load trip photos.";
const DELETE_ERROR = "Could not delete this photo.";
const DOWNLOAD_ERROR = "Could not download photos.";

export function PhotosTab() {
  const [revision, setRevision] = useState(0);
  return <Gallery key={revision} onRefresh={() => setRevision((current) => current + 1)} />;
}

function Gallery({ onRefresh }: { onRefresh: () => void }) {
  const { tripId, data } = useTripContext();
  const { user } = useAuth();
  const previews = useTripPreviews();
  const galleryRootRef = useRef<HTMLDivElement | null>(null);
  const [pageSize, setPageSize] = useState<number | null>(null);
  const {
    items: photos, setItems: setPhotos, loading, loadingMore, hasMore, failure, loadPage, empty,
  } = useCursorList(
    (cursor, signal) => bffListTripPhotos(tripId, { cursor, signal, pageSize: pageSize ?? undefined }),
    (photo) => photo.id,
    { ready: pageSize !== null, onError: useTripListAccessCheck() },
  );
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [selectedPhoto, setSelectedPhoto] = useState<TripPhoto | null>(null);
  const [photoPendingDelete, setPhotoPendingDelete] = useState<TripPhoto | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [downloadingPhotoId, setDownloadingPhotoId] = useState<string | null>(null);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const selectedPhotoId = selectedPhoto?.id ?? null;
  const selectedPhotoIndex = selectedPhoto
    ? photos.findIndex((photo) => photo.id === selectedPhoto.id)
    : -1;
  const canNavigatePreviousPhoto = selectedPhotoIndex > 0;
  const canNavigateNextPhoto =
    selectedPhotoIndex >= 0 && selectedPhotoIndex < photos.length - 1;

  const mediumAssetKey = selectedPhotoId
    ? `${tripId}:${selectedPhotoId}:medium`
    : null;
  const fetchMediumBlob = useCallback(
    (signal: AbortSignal) => {
      if (!selectedPhotoId) return Promise.reject(new Error("No selected photo."));
      return bffFetchTripPhotoAssetBlob(tripId, selectedPhotoId, "medium", {
        signal,
      });
    },
    [selectedPhotoId, tripId],
  );
  const mediumAsset = useAssetBlobUrl({
    assetKey: mediumAssetKey,
    fetchBlob: fetchMediumBlob,
  });
  const mediumError = mediumAsset.error
    ? getTripPhotoErrorMessage(mediumAsset.error, LOAD_ERROR)
    : null;

  useEffect(() => {
    setPageSize(calculateInitialPhotoPageSizeFromElement(galleryRootRef.current));
  }, [tripId]);

  async function handleConfirmDelete() {
    if (!photoPendingDelete || deleting) return;
    const photo = photoPendingDelete;
    setDeleting(true);
    setDeleteError(null);

    try {
      await bffDeleteTripPhoto(tripId, photo.id);
      previews?.remove(`${tripId}:${photo.id}:thumbnail`);
      setPhotos((current) => current.filter((item) => item.id !== photo.id));
      if (selectedPhoto?.id === photo.id) setSelectedPhoto(null);
      setSelectedIds((current) => {
        if (!current.has(photo.id)) return current;
        const next = new Set(current);
        next.delete(photo.id);
        return next;
      });
      setPhotoPendingDelete(null);
    } catch (err) {
      setDeleteError(getTripPhotoErrorMessage(err, DELETE_ERROR));
    } finally {
      setDeleting(false);
    }
  }

  function handleNavigatePreviousPhoto() {
    if (!canNavigatePreviousPhoto) return;
    setSelectedPhoto(photos[selectedPhotoIndex - 1] ?? null);
  }

  function handleNavigateNextPhoto() {
    if (!canNavigateNextPhoto) return;
    setSelectedPhoto(photos[selectedPhotoIndex + 1] ?? null);
  }

  const handleDownloadSingle = useCallback(async (photo: TripPhoto) => {
    if (downloadingPhotoId === photo.id) return;
    setDownloadError(null);
    setDownloadingPhotoId(photo.id);

    try {
      const { blob, filename } = await bffDownloadTripPhoto(tripId, photo.id);
      triggerBrowserDownload(blob, filename);
    } catch (err) {
      previews?.checkAccess(err);
      setDownloadError(getTripPhotoErrorMessage(err, DOWNLOAD_ERROR));
    } finally {
      setDownloadingPhotoId((current) => (current === photo.id ? null : current));
    }
  }, [downloadingPhotoId, previews, tripId]);

  const handleEnterSelection = useCallback((photo: TripPhoto) => {
    setDownloadError(null);
    setSelectionMode(true);
    setSelectedIds(new Set([photo.id]));
  }, []);

  const handleToggleSelect = useCallback((photo: TripPhoto) => {
    setDownloadError(null);
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(photo.id)) next.delete(photo.id);
      else next.add(photo.id);
      return next;
    });
  }, []);

  function handleSelectAll() {
    setDownloadError(null);
    setSelectedIds(new Set(photos.map((photo) => photo.id)));
  }

  function handleClearSelection() {
    setDownloadError(null);
    setSelectedIds(new Set());
  }

  function handleExitSelection() {
    if (downloadingZip) return;
    setDownloadError(null);
    setSelectionMode(false);
    setSelectedIds(new Set());
  }

  async function handleDownloadSelected() {
    if (selectedIds.size === 0 || downloadingZip) return;
    setDownloadError(null);
    setDownloadingZip(true);

    try {
      const ids = photos
        .filter((photo) => selectedIds.has(photo.id))
        .map((photo) => photo.id);
      const { blob, filename } = await bffDownloadTripPhotosZip(tripId, ids);
      triggerBrowserDownload(blob, filename);
      setSelectionMode(false);
      setSelectedIds(new Set());
    } catch (err) {
      previews?.checkAccess(err);
      setDownloadError(getTripPhotoErrorMessage(err, DOWNLOAD_ERROR));
    } finally {
      setDownloadingZip(false);
    }
  }

  const upload = user && data && data.trip.status !== "CANCELLED" && !selectionMode ? (
    <PhotoUpload
      key={`${user.id}:${tripId}`}
      tripId={tripId}
      actorId={user.id}
      onRefresh={onRefresh}
      onUploaded={(uploaded) => setPhotos((current) => [...uploaded, ...current])}
    />
  ) : null;

  return (
    <div ref={galleryRootRef} className="space-y-3">
      {deleteError ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {deleteError}
        </div>
      ) : null}
      {downloadError && !selectionMode ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {downloadError}
        </div>
      ) : null}
      {loading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : null}

      {empty ? (
        <div className="flex min-h-72 flex-col items-center justify-center px-6 py-12 text-center">
          <ImageIcon className="mb-3 size-10 text-muted-foreground" />
          <h2 className="text-base font-semibold"><span role="status">No photos yet.</span></h2>
          {upload && (
            <>
              <p className="mb-4 mt-1 text-sm text-muted-foreground">
                Take a photo or upload from your library for trip members.
              </p>
              {upload}
            </>
          )}
        </div>
      ) : null}

      {photos.length > 0 ? (
        <div className="sticky top-0 z-10 -mx-4 bg-background px-4 py-2 sm:-mx-6 sm:px-6">
          {selectionMode ? (
            <PhotoSelectionBar
              selectedCount={selectedIds.size}
              totalCount={photos.length}
              hasMore={hasMore}
              error={downloadError}
              downloading={downloadingZip}
              onDownload={() => void handleDownloadSelected()}
              onSelectAll={handleSelectAll}
              onClear={handleClearSelection}
              onCancel={handleExitSelection}
            />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <div className="flex grow items-center justify-between gap-3 sm:justify-start">
                <h2 className="text-xl font-semibold tracking-tight">
                  Photos <span className="text-sm font-normal tabular-nums text-muted-foreground">{photos.length}{hasMore && "+"}</span>
                </h2>
                <Button type="button" variant="outline" className="h-11"
                  onClick={() => { setDownloadError(null); setSelectionMode(true); }}>
                  <CheckSquare /> Select
                </Button>
              </div>
              {upload && <div className="w-full sm:w-auto">{upload}</div>}
            </div>
          )}
        </div>
      ) : null}

      {photos.length > 0 ? (
        <PhotoGrid
          photos={photos}
          tripId={tripId}
          selectionMode={selectionMode}
          selectedIds={selectedIds}
          onOpen={setSelectedPhoto}
          onToggleSelect={handleToggleSelect}
          onRequestDownload={handleDownloadSingle}
          onEnterSelection={handleEnterSelection}
        />
      ) : null}

      {(failure || hasMore) && (
        <div className="pb-4">
          {failure ? (
            <ListReadError
              failure={failure}
              message={hasMore ? "Could not load more photos." : LOAD_ERROR}
              retry={loadPage}
            />
          ) : (
            <LoadMore loading={loadingMore} onClick={loadPage} label="Load more photos" />
          )}
        </div>
      )}

      <PhotoLightbox
        photo={selectedPhoto}
        mediumUrl={mediumAsset.url}
        loading={mediumAsset.loading}
        error={mediumError}
        canNavigatePrevious={canNavigatePreviousPhoto}
        canNavigateNext={canNavigateNextPhoto}
        downloading={
          selectedPhotoId !== null && downloadingPhotoId === selectedPhotoId
        }
        onClose={() => setSelectedPhoto(null)}
        onRequestDelete={setPhotoPendingDelete}
        onRequestDownload={handleDownloadSingle}
        onNavigatePrevious={handleNavigatePreviousPhoto}
        onNavigateNext={handleNavigateNextPhoto}
        timeZone={data?.trip.timezone}
      />

      <AlertDialog
        open={photoPendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPhotoPendingDelete(null);
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete photo?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the optimized photo from the trip gallery.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                void handleConfirmDelete();
              }}
            >
              {deleting ? <Loader2 className="animate-spin" /> : null}
              Delete photo
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
