"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";

import {
  Clock3,
  Download,
  Film,
  Globe,
  Images,
  LockKeyhole,
  Loader2,
  MoreVertical,
  Music2,
  Pencil,
  Play,
  RefreshCcw,
  Share2,
  Trash2,
  TriangleAlert,
} from "lucide-react";

import { getTripMemoryErrorMessage } from "@/features/trips/domain/memory-errors";
import { getMemoryActions } from "@/features/trips/domain/memory-permissions";
import type { TripMemoryVideo } from "@/features/trips/domain/memory-types";
import type { TripStatus } from "@/features/trips/domain/types";
import { triggerBrowserDownload } from "@/features/trips/infrastructure/download-file";
import {
  bffDownloadTripMemoryVideo,
  bffFetchTripMemoryAssetBlob,
} from "@/features/trips/infrastructure/memories-api";
import { useTripPreviews } from "@/features/trips/presentation/trip-previews";
import type { MemoryStatusCheck } from "@/features/trips/presentation/use-memory-status";
import { useAssetBlobUrl, useNearViewport } from "@/features/trips/presentation/use-asset-blob-url";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";

type MemoryVideoCardProps = {
  memory: TripMemoryVideo;
  tripStatus: TripStatus | null;
  onRetry: () => void;
  onPlay: (memory: TripMemoryVideo) => void;
  /** `trigger` is the actions button when a menu item opened the dialog, so focus can return to it. */
  onDelete: (memory: TripMemoryVideo, trigger: HTMLElement | null) => void;
  onShare: (memory: TripMemoryVideo, trigger?: HTMLElement | null) => void;
  onRename?: (memory: TripMemoryVideo, trigger: HTMLElement | null) => void;
  /** Set once automatic checks have stopped for a video still being made. */
  statusCheck?: MemoryStatusCheck | null;
  onCheckStatus?: (memory: TripMemoryVideo) => void;
};

const FAILED_STATUS_LABEL = "Render failed";
const QUEUED_STATUS_LABEL = "Queued";
const RENDERING_STATUS_LABEL = "Rendering…";
const DOWNLOAD_ERROR = "Could not download this memory video.";
function isInProgressStatus(status: TripMemoryVideo["status"]): boolean {
  return status === "queued" || status === "rendering";
}

function StatusIcon({
  className,
  status,
}: {
  className?: string;
  status: TripMemoryVideo["status"];
}) {
  const iconClassName = cn("size-3.5", className);
  if (status === "failed") {
    return <TriangleAlert className={cn(iconClassName, "text-destructive")} />;
  }
  if (status === "ready") return <Film className={iconClassName} />;
  if (status === "rendering") return <Loader2 className={cn(iconClassName, "animate-spin")} />;
  return <Clock3 className={iconClassName} />;
}

function formatDuration(seconds: number | null): string | null {
  if (seconds === null) return null;
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return `${minutes}:${remaining.toString().padStart(2, "0")}`;
}

function buildDownloadFileName(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
  return `${slug || "trip-memory"}.mp4`;
}

export const MemoryVideoCard = memo(function MemoryVideoCard({
  memory,
  tripStatus,
  onRetry,
  onDelete,
  onPlay,
  onShare,
  onRename,
  statusCheck = null,
  onCheckStatus,
}: MemoryVideoCardProps) {
  const previews = useTripPreviews();
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [posterImageFailedKey, setPosterImageFailedKey] = useState<string | null>(null);
  const title = memory.title.trim() || "Untitled memory";
  const duration = formatDuration(memory.duration_seconds);
  const isReady = memory.status === "ready";
  const isInProgress = isInProgressStatus(memory.status);
  const isFailed = memory.status === "failed";
  const actions = getMemoryActions(memory, tripStatus);
  // Opening the share dialog is useful to turn a link on, or to turn an
  // enabled link off, which stays allowed on cancelled trips.
  const canShare = isReady && (actions.enableShare || actions.disableShare);
  const canDownload = isReady && memory.can_download;
  const canDelete = actions.delete && (isReady || isFailed);
  const showRename = actions.rename && onRename !== undefined;
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const renameSelectedRef = useRef(false);
  const cardRef = useRef<HTMLElement>(null);
  const checkPressedRef = useRef(false);
  const canCheckStatus = isInProgress && statusCheck !== null && onCheckStatus !== undefined;
  // A finished check removes its button. Keep a keyboard user on this card.
  useEffect(() => {
    if (canCheckStatus || !checkPressedRef.current) return;
    checkPressedRef.current = false;
    if (document.activeElement === document.body) cardRef.current?.focus();
  }, [canCheckStatus]);
  const hasMenu = showRename || canShare || canDownload || canDelete;
  const { ref, near } = useNearViewport();
  const posterAssetKey = isReady && near
    ? `${memory.trip_id}:${memory.id}:${memory.updated_at}:poster`
    : null;
  const fetchPosterBlob = useCallback(
    (signal: AbortSignal) =>
      bffFetchTripMemoryAssetBlob(memory.trip_id, memory.id, "poster", { signal }),
    [memory.id, memory.trip_id],
  );
  const posterAsset = useAssetBlobUrl({
    assetKey: posterAssetKey,
    fetchBlob: fetchPosterBlob,
    preview: "poster",
  });
  const posterUrl = posterAsset.url;
  const posterFailed =
    posterAsset.failed ||
    (posterAssetKey !== null && posterImageFailedKey === posterAssetKey);

  async function handleDownload() {
    if (downloading) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      const download = await bffDownloadTripMemoryVideo(
        memory.trip_id,
        memory.id,
        buildDownloadFileName(title),
      );
      triggerBrowserDownload(download.blob, download.filename);
    } catch (err) {
      previews?.checkAccess(err);
      setDownloadError(getTripMemoryErrorMessage(err, DOWNLOAD_ERROR));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <article
      ref={cardRef}
      tabIndex={-1}
      aria-label={title}
      className={cn(
        "group relative isolate flex flex-col overflow-hidden rounded-lg text-card-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        isInProgress
          ? "memory-progress-border border border-transparent p-[3px]"
          : "bg-background",
      )}
      data-testid={`memory-card-${memory.id}`}
      aria-busy={isInProgress || undefined}
    >
      <div
        className={cn(
          "relative z-10 flex flex-1 flex-col bg-background",
          isInProgress ? "rounded-[6px]" : "rounded-lg",
        )}
      >
        <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-muted">
          <span ref={ref} className="absolute inset-0" />
          <div className="absolute inset-0 flex items-center justify-center text-muted-foreground">
            <div className="flex size-12 items-center justify-center rounded-full border bg-background/80 shadow-sm backdrop-blur">
              <StatusIcon className="size-5" status={memory.status} />
            </div>
          </div>
          {posterUrl && !posterFailed ? (
            // eslint-disable-next-line @next/next/no-img-element -- poster is loaded as an authenticated BFF blob URL.
            <img
              alt={`${title} preview`}
              className="absolute inset-0 size-full object-cover"
              decoding="async"
              loading="lazy"
              onError={() => {
                if (!posterAssetKey) return;
                setPosterImageFailedKey(posterAssetKey);
              }}
              src={posterUrl}
            />
          ) : null}
          {isReady && <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-black/5 to-transparent" />}

          {isReady ? (
            <button
              aria-label={`Play ${title}`}
              className="absolute inset-0 flex items-center justify-center outline-none"
              onClick={() => onPlay(memory)}
              type="button"
            >
              <span className="flex size-12 items-center justify-center rounded-full bg-white/90 text-zinc-950 shadow-lg shadow-black/25 backdrop-blur transition-transform group-hover:scale-105 [button:focus-visible_&]:ring-[3px] [button:focus-visible_&]:ring-ring/70 [button:focus-visible_&]:ring-offset-1">
                <Play className="ml-0.5 size-5 fill-current" />
              </span>
            </button>
          ) : null}

          {isReady && duration ? (
            <span className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-xs font-medium tabular-nums text-white">
              {duration}
            </span>
          ) : null}

          {isInProgress ? (
            <span className="pointer-events-none absolute top-2 left-2 rounded-md bg-background px-2 py-1 text-xs font-medium text-foreground">
              {memory.status === "rendering" ? RENDERING_STATUS_LABEL : QUEUED_STATUS_LABEL}
            </span>
          ) : null}

          {isFailed ? (
            <span className="pointer-events-none absolute left-2 top-2 inline-flex items-center gap-1.5 rounded-md border border-destructive/30 bg-background/90 px-2 py-1 text-xs font-medium text-destructive backdrop-blur">
              <StatusIcon status={memory.status} />
              {FAILED_STATUS_LABEL}
            </span>
          ) : null}

          {/* modal={false}: avoids body-scroll lock and focus-trap on this small corner menu — deliberate UX choice. */}
          {hasMenu ? (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={menuTriggerRef}
                  aria-label="Memory actions"
                  className="absolute right-2 top-2 size-11 bg-background/95 backdrop-blur hover:bg-background"
                  size="icon-sm"
                  type="button"
                  variant="secondary"
                >
                  <MoreVertical />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                onCloseAutoFocus={() => {
                  // Open the dialog only after the menu has gone. On desktop the
                  // closing menu otherwise pulls focus out of the title field.
                  if (!renameSelectedRef.current) return;
                  renameSelectedRef.current = false;
                  onRename?.(memory, menuTriggerRef.current);
                }}
              >
                {showRename ? (
                  <DropdownMenuItem
                    onSelect={() => {
                      renameSelectedRef.current = true;
                    }}
                  >
                    <Pencil />
                    Rename
                  </DropdownMenuItem>
                ) : null}
                {canShare ? (
                  <DropdownMenuItem onSelect={() => onShare(memory, menuTriggerRef.current)}>
                    <Share2 />
                    Share
                  </DropdownMenuItem>
                ) : null}
                {canDownload ? (
                  <DropdownMenuItem
                    disabled={downloading}
                    onSelect={() => void handleDownload()}
                  >
                    {downloading ? <Loader2 className="animate-spin" /> : <Download />}
                    Download
                  </DropdownMenuItem>
                ) : null}
                {(showRename || canShare || canDownload) && canDelete ? <DropdownMenuSeparator /> : null}
                {canDelete ? (
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onSelect={() => onDelete(memory, menuTriggerRef.current)}
                  >
                    <Trash2 />
                    Delete memory
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>

        <div className="flex flex-1 flex-col gap-1.5 pt-3">
          <h3 className="wrap-anywhere text-base font-semibold">{title}</h3>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <Images className="size-3.5" />
              {memory.source_photo_count} photos
            </span>
            <span className="inline-flex min-w-0 items-center gap-1">
              <Music2 className="size-3.5 shrink-0" />
              <span className="truncate">{memory.music.title}</span>
            </span>
          </div>
          {isInProgress && (
            <p className="text-sm text-muted-foreground" role="status">
              {canCheckStatus
                ? statusCheck.message ?? "This is taking longer than usual."
                : "You can leave this page while the video is being made."}
            </p>
          )}
          {canCheckStatus && (
            <Button
              type="button"
              variant="outline"
              className="mb-2 h-11 self-start aria-disabled:opacity-50"
              // Unlike `disabled`, this keeps keyboard focus during the check.
              aria-disabled={statusCheck.checking}
              onClick={() => {
                if (statusCheck.checking) return;
                checkPressedRef.current = true;
                onCheckStatus(memory);
              }}
            >
              {statusCheck.checking ? <Loader2 className="animate-spin" /> : <RefreshCcw />}
              {statusCheck.checking ? "Checking…" : "Check status"}
            </Button>
          )}
          {isReady && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="inline-flex items-center gap-1.5">
                {memory.share.enabled ? <Globe className="size-4" /> : <LockKeyhole className="size-4" />}
                {memory.share.enabled ? "Anyone with the link" : "Trip members only"}
              </span>
              {canShare && (
                <Button type="button" variant="outline" className="h-11" onClick={() => onShare(memory)}>
                  <Share2 /> {memory.share.enabled ? "Manage link" : "Share"}
                </Button>
              )}
            </div>
          )}
          {isFailed && memory.render_error ? (
            <p className="text-sm text-destructive" role="alert">
              {memory.render_error.message}
            </p>
          ) : null}
          {isFailed && actions.retry && (
            <Button type="button" variant="outline" className="h-auto min-h-11 max-w-full self-start whitespace-normal" onClick={onRetry}>
              Choose photos again
            </Button>
          )}
          {downloading && <p className="text-sm text-muted-foreground" role="status">Downloading video…</p>}
          {downloadError ? (
            <p className="text-xs text-destructive" role="alert">
              {downloadError}
            </p>
          ) : null}
        </div>
      </div>
    </article>
  );
});
