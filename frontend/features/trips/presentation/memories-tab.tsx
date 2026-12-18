"use client";

import { Film, Loader2, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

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
  bffListTripMemoryStatuses,
} from "@/features/trips/infrastructure/memories-api";
import { CreateMemoryDialog } from "@/features/trips/presentation/create-memory-dialog";
import { MemoryVideoCard } from "@/features/trips/presentation/memory-video-card";
import { MemoryVideoViewer } from "@/features/trips/presentation/memory-video-viewer";
import { RenameMemoryDialog } from "@/features/trips/presentation/rename-memory-dialog";
import { ShareMemoryDialog } from "@/features/trips/presentation/share-memory-dialog";
import { useTripListAccessCheck, useTripPreviews } from "@/features/trips/presentation/trip-previews";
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
const POLL_INTERVAL_MS = 15_000;
const POLL_BACKOFF_AFTER_MS = 10 * 60_000;
const POLL_BACKOFF_INTERVAL_MS = 60_000;
const POLL_STOP_AFTER_MS = 30 * 60_000;
const LOADING_SKELETON_KEYS = ["primary", "secondary", "tertiary"] as const;
const RENAME_BLOCKED_CANCELLED = "Cancelled trips cannot change memory videos.";
const RENAME_BLOCKED = "You can no longer rename this memory video.";

type MemoryPollState = {
  firstSeenAt: number;
  lastPolledAt: number;
  updatedAt: string;
};

function hasInProgressMemory(memories: TripMemoryVideo[]): boolean {
  return memories.some(
    (memory) => memory.status === "queued" || memory.status === "rendering",
  );
}

function inProgressMemoryIds(memories: TripMemoryVideo[]): string[] {
  return memories
    .filter((memory) => memory.status === "queued" || memory.status === "rendering")
    .map((memory) => memory.id);
}

// A status poll that started before a rename can resolve after it; keep the newer row.
function newerMemory(
  current: TripMemoryVideo,
  incoming: TripMemoryVideo | undefined,
): TripMemoryVideo {
  if (!incoming) return current;
  return Date.parse(incoming.updated_at) < Date.parse(current.updated_at) ? current : incoming;
}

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
  const previews = useTripPreviews();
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
  const [renameTrigger, setRenameTrigger] = useState<HTMLElement | null>(null);
  const [memoryPendingDelete, setMemoryPendingDelete] =
    useState<TripMemoryVideo | null>(null);
  const activeMemoryIdsRef = useRef<string[]>([]);
  const activeMemoryPollStateRef = useRef<Map<string, MemoryPollState>>(new Map());
  const pollInFlightRef = useRef(false);
  const hasActiveMemory = hasInProgressMemory(memories);
  // Follow the live trip status: a cancel closes dialogs opened before it.
  const createDialogOpen = createOpen && canCreate;
  // Rename keeps its dialog open with Save locked, so a typed draft survives a cancel.
  const liveRenameMemory = renameMemory
    ? memories.find((memory) => memory.id === renameMemory.id) ?? renameMemory
    : null;
  const deleteDialogOpen = memoryPendingDelete !== null && (
    deleting || getMemoryActions(memoryPendingDelete, tripStatus).delete
  );

  useEffect(() => {
    const now = Date.now();
    const activeIds = new Set<string>();
    for (const memory of memories) {
      if (memory.status !== "queued" && memory.status !== "rendering") continue;
      activeIds.add(memory.id);
      const existing = activeMemoryPollStateRef.current.get(memory.id);
      if (!existing || existing.updatedAt !== memory.updated_at) {
        activeMemoryPollStateRef.current.set(memory.id, {
          firstSeenAt: now,
          lastPolledAt: now,
          updatedAt: memory.updated_at,
        });
      }
    }
    for (const memoryId of activeMemoryPollStateRef.current.keys()) {
      if (!activeIds.has(memoryId)) activeMemoryPollStateRef.current.delete(memoryId);
    }
    activeMemoryIdsRef.current = inProgressMemoryIds(memories);
  }, [memories]);

  useEffect(() => {
    if (!hasActiveMemory) return;

    let stopped = false;
    let controller: AbortController | null = null;
    const interval = window.setInterval(() => {
      if (pollInFlightRef.current) return;
      const now = Date.now();
      const ids = activeMemoryIdsRef.current.filter((memoryId) => {
        const state = activeMemoryPollStateRef.current.get(memoryId);
        if (!state) return false;
        const ageMs = now - state.firstSeenAt;
        if (ageMs >= POLL_STOP_AFTER_MS) return false;
        if (ageMs >= POLL_BACKOFF_AFTER_MS) {
          const backoffStartAt = state.firstSeenAt + POLL_BACKOFF_AFTER_MS;
          return (
            now - Math.max(state.lastPolledAt, backoffStartAt) >=
            POLL_BACKOFF_INTERVAL_MS
          );
        }
        return now - state.lastPolledAt >= POLL_INTERVAL_MS;
      }).slice(0, 10);
      if (ids.length === 0) return;
      for (const memoryId of ids) {
        const state = activeMemoryPollStateRef.current.get(memoryId);
        if (state) {
          activeMemoryPollStateRef.current.set(memoryId, {
            ...state,
            lastPolledAt: now,
          });
        }
      }

      pollInFlightRef.current = true;
      controller = new AbortController();
      void bffListTripMemoryStatuses(tripId, ids, {
        signal: controller.signal,
      })
        .then(({ results }) => {
          if (stopped || controller?.signal.aborted || results.length === 0) return;
          const updates = new Map(results.map((memory) => [memory.id, memory]));
          setMemories((current) =>
            current.map((memory) => newerMemory(memory, updates.get(memory.id))),
          );
        })
        .catch((error: unknown) => {
          if (!stopped) previews?.checkAccess(error);
          // Background polling is best-effort. Keep the current list visible on
          // transient network errors or throttles; the next tick can recover.
        })
        .finally(() => {
          pollInFlightRef.current = false;
        });
    }, POLL_INTERVAL_MS);

    return () => {
      stopped = true;
      controller?.abort();
      pollInFlightRef.current = false;
      window.clearInterval(interval);
    };
  }, [hasActiveMemory, previews, setMemories, tripId]);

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
      {deleteError ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {deleteError}
        </div>
      ) : null}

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
          {memories.map((memory) => (
            <MemoryVideoCard
              key={memory.id}
              memory={memory}
              tripStatus={tripStatus}
              onRename={(target, trigger) => {
                setRenameTrigger(trigger);
                setRenameMemory(target);
              }}
              onRetry={() => setCreateOpen(true)}
              onDelete={setMemoryPendingDelete}
              onPlay={setViewerMemory}
              onShare={setShareMemory}
            />
          ))}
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
          onClose={() => setShareMemory(null)}
          onShareChanged={(share) => handleShareChanged(shareMemory.id, share)}
        />
      ) : null}

      {renameMemory ? (
        <RenameMemoryDialog
          tripId={tripId}
          memory={renameMemory}
          returnFocusTo={renameTrigger}
          blockedReason={
            liveRenameMemory && getMemoryActions(liveRenameMemory, tripStatus).rename
              ? null
              : tripStatus === "CANCELLED" ? RENAME_BLOCKED_CANCELLED : RENAME_BLOCKED
          }
          onClose={() => setRenameMemory(null)}
          onRenamed={handleRenamed}
        />
      ) : null}

      <AlertDialog
        open={deleteDialogOpen}
        onOpenChange={(open) => {
          if (!open && !deleting) setMemoryPendingDelete(null);
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete memory?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the video and disables its public link. Original photos stay in the trip.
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
              Delete memory
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
