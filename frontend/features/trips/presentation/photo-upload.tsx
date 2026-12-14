"use client";

import { useEffect, useRef, useState } from "react";

import { getApiErrorCode, getApiErrorStatus } from "@/shared/http/api-errors";
import { getTripPhotoErrorMessage } from "@/features/trips/domain/photo-errors";
import type { TripPhoto } from "@/features/trips/domain/photo-types";
import {
  mergeTripPhotoFiles,
  PHOTO_UNREADABLE_MESSAGE,
  prepareTripPhotoFiles,
} from "@/features/trips/domain/prepare-trip-photo-files";
import { bffUploadTripPhotos } from "@/features/trips/infrastructure/photos-api";
import { PhotoPickers } from "@/features/trips/presentation/photo-pickers";
import { useTripListAccessCheck } from "@/features/trips/presentation/trip-previews";
import { UploadReviewDialog } from "@/features/trips/presentation/upload-review-dialog";

type Review = { id: string; files: File[]; uncertain?: boolean };

const UNCERTAIN = "Some photos may already be saved. Retry skips saved photos. Changing your selection or cancelling won’t remove them.";

function reviewId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function PhotoUpload({ tripId, actorId, onUploaded, onRefresh }: {
  tripId: string;
  actorId: string;
  onUploaded: (photos: TripPhoto[]) => void;
  onRefresh: () => void;
}) {
  const checkAccess = useTripListAccessCheck();
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preparing" | "uploading" | null>(null);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  async function select(files: File[], replaceIndex?: number) {
    if (active.current || !files.length) return;
    const task = new AbortController();
    active.current = task;
    setBusy("preparing");
    setError(null);
    try {
      const prepared = await prepareTripPhotoFiles(files, undefined, task.signal);
      if (task.signal.aborted) return;
      if (!prepared.ok) return setError(prepared.message);
      const result = await mergeTripPhotoFiles(
        review?.files ?? [], prepared.files, replaceIndex, task.signal,
      );
      if (task.signal.aborted) return;
      if (!result.ok) return setError(result.message);
      setReview({ ...review, id: review?.id ?? reviewId(), files: result.files });
    } catch {
      if (!task.signal.aborted) setError(PHOTO_UNREADABLE_MESSAGE);
    } finally {
      active.current = null;
      if (!task.signal.aborted) setBusy(null);
    }
  }

  function remove(index?: number) {
    if (active.current || !review) return;
    const files = index === undefined ? [] : review.files.filter((_, i) => i !== index);
    if (!files.length && review.uncertain) onRefresh();
    setReview(files.length ? { ...review, files } : null);
    setError(null);
  }

  async function confirm() {
    if (active.current || !review) return;
    const task = new AbortController();
    active.current = task;
    setBusy("uploading");
    setError(null);
    try {
      const uploaded = await bffUploadTripPhotos(tripId, review.files, {
        id: review.id, actorId, signal: task.signal,
      });
      if (task.signal.aborted) return;
      setReview(null);
      if (review.uncertain) onRefresh();
      else onUploaded(uploaded);
    } catch (err) {
      if (task.signal.aborted) return;
      checkAccess(err);
      const status = getApiErrorStatus(err);
      if (!status || status === 408 || (status >= 500 && getApiErrorCode(err) !== "PHOTO_STORAGE_ERROR")) {
        setReview({ ...review, uncertain: true });
      } else {
        setError(getTripPhotoErrorMessage(err, "Could not upload photos."));
      }
    } finally {
      active.current = null;
      if (!task.signal.aborted) setBusy(null);
    }
  }

  return (
    <>
      <PhotoPickers disabled={!!busy || !!review} onFilesSelected={select} />
      {!review && busy && <p role="status" className="mt-2 text-sm">Optimizing photos…</p>}
      {!review && error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      <UploadReviewDialog
        open={!!review}
        files={review?.files ?? []}
        uncertain={review?.uncertain}
        uploading={busy === "uploading"}
        optimizing={busy === "preparing"}
        error={review?.uncertain ? [error, UNCERTAIN].filter(Boolean).join(" ") : error}
        onAddFiles={select}
        onRemoveFile={remove}
        onCancel={() => remove()}
        onConfirm={confirm}
      />
    </>
  );
}
