import { wsManager } from "@/features/realtime/infrastructure/ws-manager";

type Tab = "timeline" | "expenses";

// The keyed trip layout owns this one subscription, even when Chat is closed.
export function subscribeTripTabs(
  tripId: string,
  invalidate: (tab: Tab) => void,
  loseAccess: () => void,
) {
  const subscribe = () => wsManager.send({ type: "trip.subscribe", trip_id: tripId });
  const reconcile = () => {
    invalidate("timeline");
    invalidate("expenses");
  };
  const offStatus = wsManager.onStatusChange((status) => {
    if (status === "connected") subscribe();
  });
  // Re-read after joining to close the gap between the first GET and group_add.
  const offReady = wsManager.on("trip.subscribed", (event) => {
    if (event.trip_id === tripId) reconcile();
  });
  const offHint = wsManager.on("trip.invalidated", ({ trip_id, domain }) => {
    if (trip_id === tripId && (domain === "timeline" || domain === "expenses")) {
      invalidate(domain);
    }
  });
  const offDenied = wsManager.on("trip.denied", (event) => {
    if (event.trip_id === tripId) loseAccess();
  });
  const resume = () => {
    if (document.visibilityState === "visible" && !subscribe()) reconcile();
  };
  subscribe();
  document.addEventListener("visibilitychange", resume);
  // Recover silently dropped hints and renew long-lived Channels memberships.
  const renewal = setInterval(resume, 5 * 60_000);
  return () => {
    clearInterval(renewal);
    document.removeEventListener("visibilitychange", resume);
    offReady();
    offHint();
    offDenied();
    offStatus();
    wsManager.send({ type: "trip.unsubscribe", trip_id: tripId });
  };
}
