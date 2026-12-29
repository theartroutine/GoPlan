"use client";

import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import type {
  MemoryPhotoLimits,
  TripMemorySourceMode,
  TripMemoryVideo,
} from "@/features/trips/domain/memory-types";
import { getTripMemoryErrorMessage } from "@/features/trips/domain/memory-errors";
import {
  bffCreateTripMemory,
  bffGetTripMemoryCreateOptions,
} from "@/features/trips/infrastructure/memories-api";
import { MemoryPhotoPicker } from "@/features/trips/presentation/memory-photo-picker";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";

type CreateMemoryDialogProps = {
  open: boolean;
  tripId: string;
  onCreated: (memory: TripMemoryVideo) => void;
  onOpenChange: (open: boolean) => void;
  /** Trip IANA zone for photo dates. */
  timeZone?: string;
};

const CREATE_ERROR = "Could not create memory video.";
const OPTIONS_ERROR = "Could not load memory options.";

export function CreateMemoryDialog({
  open,
  tripId,
  onCreated,
  onOpenChange,
  timeZone,
}: CreateMemoryDialogProps) {
  const [title, setTitle] = useState("");
  const [sourceMode, setSourceMode] = useState<TripMemorySourceMode>("manual");
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<string[]>([]);
  const [photoLimits, setPhotoLimits] = useState<MemoryPhotoLimits | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [optionsError, setOptionsError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setTitle("");
      setSourceMode("manual");
      setSelectedPhotoIds([]);
      setPhotoLimits(null);
      setError(null);
      setOptionsError(null);
      setSubmitting(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;

    const controller = new AbortController();
    void bffGetTripMemoryCreateOptions(tripId, { signal: controller.signal })
      .then((options) => {
        if (controller.signal.aborted) return;
        setPhotoLimits(options.photo_limits);
        setOptionsError(null);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setPhotoLimits(null);
          setOptionsError(OPTIONS_ERROR);
        }
      });

    return () => {
      controller.abort();
    };
  }, [open, tripId, attempt]);

  const togglePhoto = useCallback((photoId: string) => {
    if (submitting || !photoLimits) return;
    setSelectedPhotoIds((ids) => {
      if (ids.includes(photoId)) return ids.filter((id) => id !== photoId);
      return ids.length < photoLimits.max ? [...ids, photoId] : ids;
    });
    setError(null);
  }, [photoLimits, submitting]);

  const canCreate = sourceMode === "auto" || (
    photoLimits !== null &&
    selectedPhotoIds.length >= photoLimits.min &&
    selectedPhotoIds.length <= photoLimits.max
  );

  async function handleSubmit() {
    if (submitting || !canCreate) return;
    setError(null);
    setSubmitting(true);
    try {
      const memory = await bffCreateTripMemory(tripId, {
        source_mode: sourceMode,
        ...(sourceMode === "manual" ? { photo_ids: selectedPhotoIds } : {}),
        title: title.trim(),
      });
      onCreated(memory);
      onOpenChange(false);
    } catch (err) {
      setError(getTripMemoryErrorMessage(err, CREATE_ERROR));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!submitting) onOpenChange(next); }}>
      <DialogContent showCloseButton={!submitting} className="flex flex-col gap-3 overflow-hidden rounded-[14px] p-4 sm:max-w-3xl sm:p-6">
        <DialogHeader className="pr-9 text-left">
          <DialogTitle>Create memory</DialogTitle>
          <DialogDescription>
            Only trip members can watch until a public link is enabled.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-1">
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium">Title</span>
            <input
              className="h-11 min-w-0 rounded-lg border bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              value={title}
              maxLength={120}
              disabled={submitting}
              onChange={(event) => setTitle(event.currentTarget.value)}
            />
          </label>

          <div className="space-y-2">
            <p className="text-sm font-medium">Choose photos</p>
            <div className="grid grid-cols-2 gap-2 rounded-md bg-muted p-1">
              {(["manual", "auto"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={sourceMode === mode}
                  disabled={submitting}
                  onClick={() => { setSourceMode(mode); setError(null); }}
                  className="min-h-11 rounded-md px-3 py-2 text-sm font-medium transition-colors aria-pressed:bg-background aria-pressed:shadow-xs disabled:opacity-50"
                >
                  {mode === "manual" ? "Manual" : "Auto"}
                </button>
              ))}
            </div>
          </div>

          {sourceMode === "manual" ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-medium">
                  {photoLimits ? `Pick ${photoLimits.min} to ${photoLimits.max} in playback order` : "Photos"}
                </p>
                <p role="status" className="shrink-0 text-[0.8125rem] tabular-nums text-muted-foreground">
                  {photoLimits
                    ? `${selectedPhotoIds.length}/${photoLimits.max} selected`
                    : `${selectedPhotoIds.length} selected`}
                </p>
              </div>
              <MemoryPhotoPicker
                tripId={tripId}
                timeZone={timeZone}
                selectedIds={selectedPhotoIds}
                maxSelectable={photoLimits?.max ?? 0}
                disabled={submitting || !photoLimits}
                onTogglePhoto={togglePhoto}
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              GoPlan will choose {photoLimits ? `up to ${photoLimits.auto_pick} ` : ""}photos from the trip.
            </p>
          )}
        </div>
        {sourceMode === "manual" && optionsError && (
          <div role="alert" className="flex items-center justify-between gap-2 text-sm text-destructive">
            {optionsError}
            <Button variant="outline" onClick={() => { setOptionsError(null); setAttempt(attempt + 1); }}>Retry</Button>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        <DialogFooter className="flex-row flex-wrap items-center justify-end border-t pt-3 [&_button]:h-11">
          {sourceMode === "manual" && photoLimits && selectedPhotoIds.length < photoLimits.min && (
            <p className="mr-auto text-sm text-muted-foreground">
              Select {photoLimits.min - selectedPhotoIds.length} more
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={submitting || !canCreate}
            onClick={() => void handleSubmit()}
          >
            {submitting ? <Loader2 className="animate-spin" /> : null}
            Create memory
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
