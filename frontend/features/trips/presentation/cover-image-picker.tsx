"use client";

import { useEffect, useRef, useState } from "react";
import { Upload, X } from "lucide-react";

import { bffUploadTripCover } from "@/features/trips/infrastructure/trips-api";
import {
  IMAGE_INPUT_ACCEPT,
  preprocessImageFile,
} from "@/shared/lib/image-preprocess";
import { TripCoverImage } from "@/features/trips/presentation/trip-cover-image";
import { extractAxiosErrorDetail } from "@/shared/http/api-errors";
import { Button } from "@/shared/ui/button";

// Mirrors backend TRIP_COVER_MAX_EDGE / TRIP_COVER_MAX_BYTES.
const COVER_PREPROCESS_TARGET = { maxEdgePx: 2560, maxBytes: 10 * 1024 * 1024 };

type Props = {
  /** URL shown in the preview. Empty string falls back to app default placeholder. */
  coverUrl: string;
  /** Called with the new permanent /media/... URL after the user uploads a custom image. */
  onChange: (url: string) => void;
  /** True from choosing a photo until it is uploaded, fails or is canceled. */
  onPendingChange: (pending: boolean) => void;
};

export function CoverImagePicker({ coverUrl, onChange, onPendingChange }: Props) {
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The current choice. Anything that finishes for an aborted one is ignored.
  const choiceRef = useRef<AbortController | null>(null);

  useEffect(() => () => choiceRef.current?.abort(), []);

  function setPending(pending: boolean) {
    setUploading(pending);
    onPendingChange(pending);
  }

  function cancelUpload() {
    choiceRef.current?.abort();
    setPending(false);
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Reset so the same file can be re-selected
    e.target.value = "";
    if (!file) return;

    choiceRef.current?.abort();
    const choice = new AbortController();
    choiceRef.current = choice;
    setUploadError(null);
    setPending(true);
    try {
      const result = await preprocessImageFile(file, COVER_PREPROCESS_TARGET);
      if (choice.signal.aborted) return;
      if (!result.ok) {
        setUploadError(
          result.code === "UNSUPPORTED"
            ? "Use a JPEG, PNG, WebP, or HEIC image."
            : "Could not read this photo. Convert it to JPEG and try again.",
        );
        return;
      }
      const url = await bffUploadTripCover(result.file, choice.signal);
      if (!choice.signal.aborted) onChange(url);
    } catch (error) {
      if (choice.signal.aborted) return;
      setUploadError(
        extractAxiosErrorDetail(
          error,
          "Failed to upload. Try a different image (JPEG, PNG, WebP, or HEIC).",
        ),
      );
    } finally {
      if (!choice.signal.aborted) setPending(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-4">
      <div className="relative h-16 w-24 rounded-lg overflow-hidden bg-muted">
        <TripCoverImage
          coverUrl={coverUrl}
          alt="Trip cover preview"
          fill
          loading="eager"
          fetchPriority="high"
          className="object-cover"
          sizes="96px"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={uploading ? cancelUpload : () => fileInputRef.current?.click()}
          className="gap-1.5"
        >
          {uploading ? <X className="h-3.5 w-3.5" /> : <Upload className="h-3.5 w-3.5" />}
          {uploading ? "Cancel upload" : "Change cover image"}
        </Button>
        <span role="status" className="text-sm text-muted-foreground">
          {uploading && "Uploading…"}
        </span>
        <input
          ref={fileInputRef}
          type="file"
          accept={IMAGE_INPUT_ACCEPT}
          className="hidden"
          onChange={handleFileChange}
        />
        {uploadError && (
          <p role="alert" className="text-sm text-destructive">{uploadError}</p>
        )}
      </div>
    </div>
  );
}
