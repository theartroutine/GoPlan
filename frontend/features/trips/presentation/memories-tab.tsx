"use client";

import { Film, Loader2, Plus } from "lucide-react";
import { useCallback, useState } from "react";

import type {
  TripMemoryShare,
  TripMemoryVideo,
} from "@/features/trips/domain/memory-types";
import { getTripMemoryErrorMessage } from "@/features/trips/domain/memory-errors";
import {
  getMemoryActions,
  tripAcceptsMemoryChanges,
} from "@/features/trips/domain/memory-permissions";
import {
  bffDeleteTripMemory,
  bffListTripMemories,
} from "@/features/trips/infrastructure/memories-api";
import { CreateMemoryDialog } from "@/features/trips/presentation/create-memory-dialog";
import { MemoryVideoCard } from "@/features/trips/presentation/memory-video-card";
import { MemoryVideoViewer } from "@/features/trips/presentation/memory-video-viewer";
import { RenameMemoryDialog } from "@/features/trips/presentation/rename-memory-dialog";
import { ShareMemoryDialog } from "@/features/trips/presentation/share-memory-dialog";
import { useMemoryStatus } from "@/features/trips/presentation/use-memory-status";
import { useTripListAccessCheck } from "@/features/trips/presentation/trip-previews";
import { useTripContext } from "@/features/trips/presentation/trip-context";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/shared/ui/dialog";

const LOAD_ERROR = "Could not load trip memories.";
const DELETE_ERROR = "Could not delete this memory video.";
const LOADING_SKELETON_KEYS = ["primary", "secondary", "tertiary"] as const;
const RENAME_BLOCKED_CANCELLED = "Cancelled trips cannot change memory videos.";
const RENAME_BLOCKED = "You can no longer rename this memory video.";
const RENAME_BLOCKED_DELETED = "This memory video is no longer available.";

function MemoryLoadingSkeleton() {
  return (
    <div
      className="grid grid-cols-1 gap-x-5 gap-y-8 sm:grid-cols-2 xl:grid-cols-3"
      role="status"
    >
      <span className="sr-only">Loading memories</span>
      {LOADING_SKELETON_KEYS.map((key) => (
        <div
          className="overflow-hidden rounded-lg border border-border bg-card shadow-xs"
          key={key}
        >
          <div className="aspect-video w-full animate-pulse bg-muted" />
          <div className="space-y-2 p-3">
            <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
            <div className="flex gap-2">
              <div className="h-3 w-20 animate-pulse rounded bg-muted" />
              <div className="h-3 w-24 animate-pulse rounded bg-muted" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function MemoriesTab() {
  const { tripId, data: tripData } = useTripContext();
  const tripStatus = tripData?.trip.status ?? null;
  const canCreate = tripAcceptsMemoryChanges(tripStatus);
  const {
    items: memories, setItems: setMemories, loading, loadingMore, hasMore, failure, loadPage, empty,
  } = useCursorList(
    (cursor, signal) => bffListTripMemories(tripId, { cursor, signal }),
    (memory) => memory.id,
    { onError: useTripListAccessCheck() },
  );
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [viewerMemory, setViewerMemory] = useState<TripMemoryVideo | null>(null);
  const [shareMemory, setShareMemory] = useState<TripMemoryVideo | null>(null);
  const [renameMemory, setRenameMemory] = useState<TripMemoryVideo | null>(null);
  const [menuTrigger, setMenuTrigger] = useState<HTMLElement | null>(null);
  const [memoryPendingDelete, setMemoryPendingDelete] =
    useState<TripMemoryVideo | null>(null);
  const { checkStatus, statusCheckFor } = useMemoryStatus(tripId, memories, setMemories);
  // Follow the live trip status: a cancel closes dialogs opened before it.
  const createDialogOpen = createOpen && canCreate;
  // Rename keeps its dialog open with Save locked, so a typed draft survives a cancel.
  const liveRenameMemory = renameMemory
    ? memories.find((memory) => memory.id === renameMemory.id) ?? null
    : null;
  const deleteDialogOpen = memoryPendingDelete !== null && (
    deleting || getMemoryActions(memoryPendingDelete, tripStatus).delete
  );

  const handleRename = useCallback((target: TripMemoryVideo, trigger: HTMLElement | null) => {
    setMenuTrigger(trigger);
    setRenameMemory(target);
  }, []);

  const handleRetry = useCallback(() => setCreateOpen(true), []);

  const handleDelete = useCallback((target: TripMemoryVideo, trigger: HTMLElement | null) => {
    setMenuTrigger(trigger);
    setMemoryPendingDelete(target);
  }, []);

  const handleShare = useCallback((target: TripMemoryVideo, trigger: HTMLElement | null = null) => {
    setMenuTrigger(trigger);
    setShareMemory(target);
  }, []);

  function handleCreated(memory: TripMemoryVideo) {
    setMemories((current) => [memory, ...current.filter((item) => item.id !== memory.id)]);
    setCreateOpen(false);
  }

  function handleShareChanged(memoryId: string, share: TripMemoryShare) {
    setMemories((current) =>
      current.map((memory) =>
        memory.id === memoryId ? { ...memory, share } : memory,
      ),
    );
    setShareMemory((current) =>
      current?.id === memoryId ? { ...current, share } : current,
    );
  }

  // The viewer and share dialogs are modal, so neither is open during a rename;
  // they read the updated row from this list when opened next.
  function handleRenamed(updated: TripMemoryVideo) {
    setMemories((current) =>
      current.map((memory) => (memory.id === updated.id ? updated : memory)),
    );
    setRenameMemory(null);
  }

  async function handleConfirmDelete() {
    if (!memoryPendingDelete || deleting) return;
    if (!getMemoryActions(memoryPendingDelete, tripStatus).delete) return;
    const memory = memoryPendingDelete;
    setDeleting(true);
    setDeleteError(null);

    try {
      await bffDeleteTripMemory(tripId, memory.id);
      setMemories((current) => current.filter((item) => item.id !== memory.id));
      setMemoryPendingDelete(null);
      if (viewerMemory?.id === memory.id) setViewerMemory(null);
      if (shareMemory?.id === memory.id) setShareMemory(null);
      if (renameMemory?.id === memory.id) setRenameMemory(null);
    } catch (err) {
      setDeleteError(getTripMemoryErrorMessage(err, DELETE_ERROR));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-4">
      {memories.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {memories.length}{hasMore && "+"} {memories.length === 1 && !hasMore ? "video" : "videos"}
          </p>
          {canCreate && (
            <Button type="button" className="h-11" onClick={() => setCreateOpen(true)}>
              <Plus /> Create memory
            </Button>
          )}
        </div>
      )}

      {loading ? (
        <MemoryLoadingSkeleton />
      ) : null}

      {empty ? (
        <div className="flex min-h-72 flex-col items-center justify-center px-6 py-12 text-center">
          <div className="mb-3 flex size-10 items-center justify-center text-muted-foreground">
            <Film className="size-10" />
          </div>
          <h2 className="text-base font-semibold"><span role="status">No memories yet.</span></h2>
          {canCreate ? (
            <>
              <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                Choose trip photos to make a video. Only trip members can watch until you enable a public link.
              </p>
              <Button type="button" className="mt-4 h-11" onClick={() => setCreateOpen(true)}>
                <Plus />
                Create memory
              </Button>
            </>
          ) : tripStatus === "CANCELLED" ? (
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">
              This trip was cancelled, so new memory videos cannot be made.
            </p>
          ) : null}
        </div>
      ) : null}

      {memories.length > 0 && (
        <div className="grid grid-cols-1 gap-x-5 gap-y-8 sm:grid-cols-2 xl:grid-cols-3">
          {memories.map((memory) => {
            const statusCheck = statusCheckFor(memory);
            return (
              <MemoryVideoCard
                key={memory.id}
                memory={memory}
                tripStatus={tripStatus}
                statusCheck={statusCheck}
                onCheckStatus={statusCheck ? checkStatus : undefined}
                onRename={handleRename}
                onRetry={handleRetry}
                onDelete={handleDelete}
                onPlay={setViewerMemory}
                onShare={handleShare}
              />
            );
          })}
        </div>
      )}

      {failure ? (
        <ListReadError
          failure={failure}
          message={hasMore ? "Could not load more memories." : LOAD_ERROR}
          retry={loadPage}
        />
      ) : hasMore && (
        <LoadMore loading={loadingMore} onClick={loadPage} />
      )}

      <CreateMemoryDialog
        tripId={tripId}
        timeZone={tripData?.trip.timezone}
        open={createDialogOpen}
        onOpenChange={setCreateOpen}
        onCreated={handleCreated}
      />

      <Dialog
        open={viewerMemory !== null}
        onOpenChange={(open) => {
          if (!open) setViewerMemory(null);
        }}
      >
        <DialogContent className="sm:max-w-3xl" showCloseButton={false}>
          <DialogTitle className="sr-only">Memory video viewer</DialogTitle>
          <DialogDescription className="sr-only">
            Watch the selected trip memory video.
          </DialogDescription>
          {viewerMemory ? (
            <MemoryVideoViewer
              tripId={tripId}
              memory={viewerMemory}
              onClose={() => setViewerMemory(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      {shareMemory ? (
        <ShareMemoryDialog
          tripId={tripId}
          memory={shareMemory}
          tripStatus={tripStatus}
          returnFocusTo={menuTrigger}
          onClose={() => setShareMemory(null)}
          onShareChanged={(share) => handleShareChanged(shareMemory.id, share)}
        />
      ) : null}

      {renameMemory ? (
        <RenameMemoryDialog
          tripId={tripId}
          memory={renameMemory}
          returnFocusTo={menuTrigger}
          blockedReason={
            !liveRenameMemory
              ? RENAME_BLOCKED_DELETED
              : getMemoryActions(liveRenameMemory, tripStatus).rename ? null
              : tripStatus === "CANCELLED" ? RENAME_BLOCKED_CANCELLED : RENAME_BLOCKED
          }
          onClose={() => setRenameMemory(null)}
          onRenamed={handleRenamed}
        />
      ) : null}

      <AlertDialog
        open={deleteDialogOpen}
        onOpenChange={(open) => {
          if (open || deleting) return;
          setMemoryPendingDelete(null);
          setDeleteError(null);
        }}
      >
        <AlertDialogContent
          size="sm"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // A deleted card takes its menu button with it.
            const target = menuTrigger?.isConnected ? menuTrigger : document.getElementById("main-content");
            target?.focus({ preventScroll: true });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Delete memory?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the video and disables its public link. Original photos stay in the trip.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && <p role="alert" className="text-sm text-destructive">{deleteError}</p>}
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
              Delete memory
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
