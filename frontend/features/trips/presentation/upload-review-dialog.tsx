"use client";

/* eslint-disable @next/next/no-img-element -- Blob object URLs cannot be optimized by next/image. */

import { Loader2, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import { CameraButton, PhotoPickers } from "./photo-pickers";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";

const ONE_KB = 1024;
const ONE_MB = ONE_KB * 1024;

function formatBytes(bytes: number): string {
  if (bytes >= ONE_MB) return `${(bytes / ONE_MB).toFixed(1)} MB`;
  if (bytes >= ONE_KB) return `${(bytes / ONE_KB).toFixed(1)} KB`;
  return `${bytes} B`;
}

// Camera metadata can repeat. Keep keys stable without retaining discarded files.
function createPreviewKey() {
  const keys = new WeakMap<File, number>();
  let next = 0;
  return (file: File) => {
    const existing = keys.get(file);
    if (existing !== undefined) return existing;
    const key = next++;
    keys.set(file, key);
    return key;
  };
}

function LocalPreview({ file }: { file: File }) {
  const attach = useCallback((image: HTMLImageElement | null) => {
    if (!image) return;
    const url = URL.createObjectURL(file);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return <img ref={attach} alt={file.name} className="size-full object-contain" />;
}

export type UploadReviewDialogProps = {
  open: boolean;
  files: File[];
  uncertain?: boolean;
  uploading: boolean;
  optimizing: boolean;
  error: string | null;
  onAddFiles: (extra: File[], replaceIndex?: number) => void;
  onRemoveFile: (index: number) => void;
  onCancel: () => void;
  onConfirm: () => void;
};

export function UploadReviewDialog({
  open,
  files,
  uncertain,
  uploading,
  optimizing,
  error,
  onAddFiles,
  onRemoveFile,
  onCancel,
  onConfirm,
}: UploadReviewDialogProps) {
  const [previewKey] = useState(createPreviewKey);
  const removeButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const busy = uploading || optimizing;
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const count = files.length;
  const uploadLabel =
    count === 1 ? "Upload 1 photo" : `Upload ${count} photos`;
  const summary =
    count === 1
      ? `1 photo · ${formatBytes(totalBytes)}`
      : `${count} photos · ${formatBytes(totalBytes)}`;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onCancel()}>
      <DialogContent
        className="gap-3 p-4 sm:max-w-2xl sm:p-6"
        showCloseButton={!busy}
      >
        <DialogHeader className="text-left">
          <DialogTitle>Review photos</DialogTitle>
          <DialogDescription>{summary}</DialogDescription>
        </DialogHeader>

        <div className="grid max-h-[42dvh] grid-cols-2 gap-2 overflow-y-auto sm:[&:has(>div:nth-child(3))]:grid-cols-3">
          {open && files.map((file, index) => (
            <div
              key={previewKey(file)}
              className={count === 1 ? "col-span-full" : "min-w-0"}
            >
              <div className={`relative overflow-hidden rounded-lg bg-muted ${count === 1 ? "h-[32dvh]" : "aspect-square"}`}>
                <LocalPreview file={file} />
                <button
                  ref={(button) => { removeButtons.current[index] = button; }}
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={(event) => {
                    if (event.currentTarget === document.activeElement) {
                      const buttons = removeButtons.current;
                      const neighbor = buttons[index + 1] ?? buttons[index - 1];
                      neighbor?.focus({ preventScroll: true });
                    }
                    onRemoveFile(index);
                  }}
                  disabled={busy}
                  className="absolute right-1 top-1 flex size-11 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80 focus-visible:ring-2 focus-visible:ring-inset disabled:opacity-50"
                >
                  <X className="size-5" />
                </button>
              </div>
              <CameraButton
                retake={file.name}
                disabled={busy}
                onFilesSelected={(replacement) => onAddFiles(replacement, index)}
              />
            </div>
          ))}
        </div>

        <PhotoPickers adding disabled={busy} onFilesSelected={onAddFiles} />

        {busy ? (
          <p className="text-center text-sm text-muted-foreground" role="status">
            {uploading ? "Uploading photos…" : "Optimizing photos…"}
          </p>
        ) : null}

        {error ? (
          <div
            role="alert"
            className={uncertain ? "rounded-md bg-muted px-3 py-2 text-sm" : "rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"}
          >
            {error}
          </div>
        ) : null}

        <DialogFooter>
          <Button type="button" className="h-11" variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" className="h-11" onClick={onConfirm} disabled={busy || count === 0}>
            {uploading ? <Loader2 className="animate-spin" /> : null}
            {uncertain ? "Retry upload" : uploadLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
