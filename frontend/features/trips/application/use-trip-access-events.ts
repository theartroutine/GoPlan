import { useEffect, useEffectEvent } from "react";

import { wsManager } from "@/features/realtime/infrastructure/ws-manager";

export type TripAccessEvent =
  | { kind: "removed" | "cancelled"; tripId: string }
  | { kind: "connected" };

/** Reports live access changes only. Notification history can name a trip the
 *  person has since rejoined, so it never counts as a removal. Events are hints:
 *  callers confirm them with an authorized read. */
export function useTripAccessEvents(callback: (event: TripAccessEvent) => void) {
  const onEvent = useEffectEvent(callback);
  useEffect(() => {
    const offNotice = wsManager.on("notification", ({ event, notification }) => {
      if (event !== "created" || !notification || typeof notification !== "object" ||
        !("notification_type" in notification) || !("payload" in notification)) return;
      const { notification_type: type, payload } = notification;
      if (type !== "TRIP_MEMBER_REMOVED" && type !== "TRIP_CANCELLED") return;
      if (payload && typeof payload === "object" && "trip_id" in payload && typeof payload.trip_id === "string") {
        onEvent({ kind: type === "TRIP_CANCELLED" ? "cancelled" : "removed", tripId: payload.trip_id });
      }
    });
    // Changes made before this connection, first or recovered, sent no event here.
    const offStatus = wsManager.onStatusChange((status) => {
      if (status === "connected") onEvent({ kind: "connected" });
    });
    return () => {
      offNotice();
      offStatus();
    };
  }, []);
}
