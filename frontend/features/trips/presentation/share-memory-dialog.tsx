"use client";

import { Copy, Loader2, Share2, Unlink } from "lucide-react";
import { useState } from "react";

import type {
  TripMemoryShare,
  TripMemoryVideo,
} from "@/features/trips/domain/memory-types";
import { getTripMemoryErrorMessage } from "@/features/trips/domain/memory-errors";
import { getMemoryActions } from "@/features/trips/domain/memory-permissions";
import type { TripStatus } from "@/features/trips/domain/types";
import {
  bffDisableTripMemoryShareLink,
  bffEnableTripMemoryShareLink,
} from "@/features/trips/infrastructure/memories-api";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";

type ShareMemoryDialogProps = {
  memory: TripMemoryVideo;
  tripId: string;
  tripStatus: TripStatus | null;
  /** Element to focus after the dialog closes, such as the menu button that opened it. */
  returnFocusTo?: HTMLElement | null;
  onClose: () => void;
  onShareChanged: (share: TripMemoryShare) => void;
};

const SHARE_ERROR = "Could not update public share link.";
const COPY_ERROR = "Could not copy link.";
const NATIVE_SHARE_ERROR = "Could not share link.";

type NavigatorWithShare = Navigator & {
  share?: (data: ShareData) => Promise<void>;
};

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export function ShareMemoryDialog({
  memory,
  tripId,
  tripStatus,
  returnFocusTo = null,
  onClose,
  onShareChanged,
}: ShareMemoryDialogProps) {
  const [share, setShare] = useState(memory.share);
  const [revoked, setRevoked] = useState(false);
  const [confirmEnable, setConfirmEnable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // Use the local link state: this dialog turns the link on and off itself.
  const actions = getMemoryActions({ ...memory, share }, tripStatus);
  const confirming = confirmEnable && actions.enableShare;
  const canNativeShare =
    share.enabled && !!share.url && typeof (navigator as NavigatorWithShare).share === "function";

  async function handleEnable() {
    if (!actions.enableShare) return;
    setBusy(true);
    setMessage(null);
    try {
      const nextShare = await bffEnableTripMemoryShareLink(tripId, memory.id);
      setShare(nextShare);
      onShareChanged(nextShare);
      setConfirmEnable(false);
    } catch (err) {
      setMessage(getTripMemoryErrorMessage(err, SHARE_ERROR));
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable() {
    if (!actions.disableShare) return;
    setBusy(true);
    setMessage(null);
    try {
      const nextShare = await bffDisableTripMemoryShareLink(tripId, memory.id);
      setRevoked(true);
      setShare(nextShare);
      onShareChanged(nextShare);
    } catch (err) {
      setMessage(getTripMemoryErrorMessage(err, SHARE_ERROR));
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy() {
    if (!share.url) return;
    try {
      await navigator.clipboard.writeText(share.url);
      setMessage("Link copied.");
    } catch {
      setMessage(COPY_ERROR);
    }
  }

  async function handleNativeShare() {
    if (!share.url || !canNativeShare) return;
    try {
      await (navigator as NavigatorWithShare).share?.({
        title: memory.title || "Trip memory",
        url: share.url,
      });
    } catch (error) {
      if (!isAbortError(error)) setMessage(NATIVE_SHARE_ERROR);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => {
      if (!open && !busy) onClose();
    }}>
      <DialogContent
        showCloseButton={!busy}
        className="rounded-[14px] [&_button]:h-auto [&_button]:min-h-11 [&_button]:max-w-full [&_button]:whitespace-normal"
        {...(returnFocusTo && {
          onCloseAutoFocus: (event: Event) => {
            if (!returnFocusTo.isConnected) return;
            event.preventDefault();
            returnFocusTo.focus();
          },
        })}
      >
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>{confirming ? "Enable public link?" : "Share memory"}</DialogTitle>
          <DialogDescription aria-live="polite">
            {confirming
              ? "Anyone with the link can see the title and video, including people outside the trip. Disabling the link cannot remove saved copies."
              : share.enabled
                ? "Anyone with the link can watch this video without signing in."
                : "Only trip members can watch this video."}
          </DialogDescription>
        </DialogHeader>
        <p className="wrap-anywhere font-medium">{memory.title.trim() || "Untitled memory"}</p>
        {message && <p role={confirming ? "alert" : "status"} className="text-sm">{message}</p>}
        {confirming ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button autoFocus variant="outline" disabled={busy}
              onClick={() => { setMessage(null); setConfirmEnable(false); }}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void handleEnable()}>
              {busy && <Loader2 className="animate-spin" />}
              Make link public
            </Button>
          </div>
        ) : share.enabled ? (
          <>
            {share.url && (
              <div className="select-all rounded-md border bg-muted px-3 py-2 text-sm break-all">
                {share.url}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {share.url && (
                <Button disabled={busy} onClick={() => void handleCopy()}>
                  <Copy /> Copy link
                </Button>
              )}
              {canNativeShare && (
                <Button variant="outline" disabled={busy} onClick={() => void handleNativeShare()}>
                  <Share2 /> Share
                </Button>
              )}
              {actions.disableShare && (
                <Button variant="destructive" disabled={busy} onClick={() => void handleDisable()}>
                  {busy ? <Loader2 className="animate-spin" /> : <Unlink />}
                  Disable link
                </Button>
              )}
            </div>
          </>
        ) : (
          <>
            {revoked && <p role="status" className="text-sm">Public link disabled.</p>}
            {actions.enableShare ? (
              <Button disabled={busy} onClick={() => { setMessage(null); setConfirmEnable(true); }}>
                <Share2 /> Enable public link
              </Button>
            ) : tripStatus === "CANCELLED" ? (
              <p className="text-sm text-muted-foreground">
                This trip was cancelled, so the public link cannot be turned back on.
              </p>
            ) : null}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
