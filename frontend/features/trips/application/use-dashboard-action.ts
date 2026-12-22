import { useEffect, useRef, useState } from "react";

import type { Notification } from "@/features/notifications/domain/types";
import { useTripAccessEvents } from "@/features/trips/application/use-trip-access-events";
import type { DashboardAction } from "@/features/trips/domain/types";
import { bffDashboardAction } from "@/features/trips/infrastructure/trips-api";
import { readFailure } from "@/shared/http/read-failure";

export function useDashboardAction(notifications: Notification[]) {
  const [action, setAction] = useState<DashboardAction | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const activeRead = useRef<AbortController | null>(null);

  function refresh() {
    setAction(null);
    setFailed(false);
    setAttempt((current) => current + 1);
  }

  // Retire a revoked preview at once and recheck without hiding other actions.
  useTripAccessEvents((event) => {
    // Effect cleanup runs after a render, and a late response could land first.
    activeRead.current?.abort();
    if (event.kind !== "connected") {
      setAction((current) => current && "trip_id" in current && current.trip_id === event.tripId ? null : current);
    }
    setAttempt((current) => current + 1);
  });

  // A notice found in history only prompts a read. The person may have rejoined.
  const accessChange = notifications.find((item) =>
    item.notification_type === "TRIP_MEMBER_REMOVED" || item.notification_type === "TRIP_CANCELLED"
  )?.id;
  const invitations = notifications
    .filter((item) => item.notification_type === "TRIP_INVITATION")
    .map((item) => `${item.id}:${item.payload.invitation_status}`)
    .join(",");

  useEffect(() => {
    const controller = new AbortController();
    activeRead.current = controller;
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function onVisibilityChange() {
      if (!document.hidden) refresh();
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    bffDashboardAction(signal).then(
      (next) => {
        if (signal.aborted) return;
        if (next?.kind === "activity") {
          const remaining = Date.parse(next.starts_at) - Date.now();
          if (remaining <= 0) {
            setAction(null);
            return;
          }
          timer = setTimeout(refresh, remaining);
        }
        setAction(next);
        setFailed(false);
      },
      (error) => {
        if (signal.aborted) return;
        setAction(null);
        setFailed(readFailure(error) === "temporary");
      },
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [attempt, accessChange, invitations]);

  const resolved = action?.kind === "invitation" && notifications.some((item) =>
    item.notification_type === "TRIP_INVITATION" &&
    item.payload.invitation_id === action.invitation_id &&
    item.payload.invitation_status !== "PENDING"
  );
  return { action: resolved ? null : action, failed, refresh };
}
