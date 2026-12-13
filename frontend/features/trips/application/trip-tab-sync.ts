import { clearOfflineTrip } from "@/shared/offline/session";
import { wsManager } from "@/features/realtime/infrastructure/ws-manager";

export type TripInvalidation = "timeline" | "expenses" | "trip" | "polls" | "checklist" | "documents" | "all";

// The keyed trip layout owns this one subscription, even when Chat is closed.
export function subscribeTripTabs(
  tripId: string,
  invalidate: (tab: TripInvalidation) => void,
  loseAccess: () => void,
  onFirstJoin: () => void,
) {
  let attached = true;
  let started = false;
  const subscribe = () => {
    started = true;
    return wsManager.send({ type: "trip.subscribe", trip_id: tripId });
  };
  const reconcile = () => invalidate("all");
  const offStatus = wsManager.onStatusChange((status) => {
    if (status === "connected") subscribe();
  });
  // Re-read after joining to close the gap between the first GET and group_add.
  let joined = false;
  const offReady = wsManager.on("trip.subscribed", (event) => {
    if (event.trip_id !== tripId) return;
    if (joined) reconcile();
    else onFirstJoin();
    joined = true;
  });
  const offHint = wsManager.on("trip.invalidated", ({ trip_id, domain }) => {
    if (trip_id !== tripId) return;
    if (domain === "timeline" || domain === "expenses" || domain === "trip" ||
      domain === "polls" || domain === "checklist" || domain === "documents") {
      invalidate(domain);
    }
  });
  const offDenied = wsManager.on("trip.denied", (event) => {
    if (event.trip_id === tripId) {
      void clearOfflineTrip(tripId);
      loseAccess();
    }
  });
  const resume = () => {
    if (!document.hidden) reconcile();
  };
  // Ignore the abandoned Strict Mode mount. A second acknowledgement would
  // otherwise look like a reconnect and invalidate every active read.
  queueMicrotask(() => {
    if (attached && !started) subscribe();
  });
  // Queue first so Today's immediate foreground reload can consume the same
  // invalidation. Waiting for another socket acknowledgment would fetch twice.
  document.addEventListener("visibilitychange", resume, true);
  // Recover silently dropped hints and renew long-lived Channels memberships.
  const renewal = setInterval(() => {
    if (!document.hidden && !subscribe()) reconcile();
  }, 5 * 60_000);
  return () => {
    attached = false;
    clearInterval(renewal);
    document.removeEventListener("visibilitychange", resume, true);
    offReady();
    offHint();
    offDenied();
    offStatus();
    if (started) wsManager.send({ type: "trip.unsubscribe", trip_id: tripId });
  };
}
