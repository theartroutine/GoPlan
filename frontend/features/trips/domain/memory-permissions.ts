import type { TripMemoryVideo } from "@/features/trips/domain/memory-types";
import type { TripStatus } from "@/features/trips/domain/types";

export type MemoryActions = {
  rename: boolean;
  retry: boolean;
  delete: boolean;
  enableShare: boolean;
  disableShare: boolean;
};

/**
 * Memory videos can be created or changed unless the trip is cancelled.
 * An unknown status (trip not loaded yet) stays closed.
 */
export function tripAcceptsMemoryChanges(tripStatus: TripStatus | null | undefined): boolean {
  return tripStatus != null && tripStatus !== "CANCELLED";
}

/**
 * Combines the server flags with the live trip status, so a list or dialog
 * loaded before the trip was cancelled stops offering changes. Disabling a
 * public link needs only the creator or captain role and stays available on
 * cancelled trips, so privacy can always be restored.
 */
export function getMemoryActions(
  memory: Pick<
    TripMemoryVideo,
    "can_manage" | "can_rename" | "can_retry" | "can_delete" | "can_enable_share" | "share"
  >,
  tripStatus: TripStatus | null | undefined,
): MemoryActions {
  const tripOpen = tripAcceptsMemoryChanges(tripStatus);
  return {
    rename: tripOpen && memory.can_rename,
    retry: tripOpen && memory.can_retry,
    delete: tripOpen && memory.can_delete,
    enableShare: tripOpen && memory.can_enable_share,
    disableShare: memory.can_manage && memory.share.enabled,
  };
}
