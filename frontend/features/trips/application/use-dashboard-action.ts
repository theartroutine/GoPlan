import { useEffect, useState } from "react";

import type { Notification } from "@/features/notifications/domain/types";
import type { DashboardAction } from "@/features/trips/domain/types";
import { bffDashboardAction } from "@/features/trips/infrastructure/trips-api";
import { readFailure } from "@/shared/http/read-failure";

export function useDashboardAction(notifications: Notification[]) {
  const [result, setResult] = useState<{ action: DashboardAction; accessChange?: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  function refresh() {
    setResult(null);
    setFailed(false);
    setAttempt((current) => current + 1);
  }

  // Recheck permission changes immediately. Reading a notification alone changes nothing.
  const revocation = notifications.find((item) =>
    item.notification_type === "TRIP_MEMBER_REMOVED" || item.notification_type === "TRIP_CANCELLED"
  );
  const accessChange = revocation?.id;
  const invitations = notifications
    .filter((item) => item.notification_type === "TRIP_INVITATION")
    .map((item) => `${item.id}:${item.payload.invitation_status}`)
    .join(",");

  useEffect(() => {
    const controller = new AbortController();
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
            setResult(null);
            return;
          }
          timer = setTimeout(refresh, remaining);
        }
        setResult(next ? { action: next, accessChange } : null);
        setFailed(false);
      },
      (error) => {
        if (signal.aborted) return;
        setResult(null);
        setFailed(readFailure(error) === "temporary");
      },
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [attempt, accessChange, invitations]);

  // Opening Notifications also loads historical changes for unrelated trips.
  const action = result?.action;
  const revoked = action && "trip_id" in action && result.accessChange !== accessChange &&
    revocation?.payload.trip_id === action.trip_id;
  const resolved = action?.kind === "invitation" && notifications.some((item) =>
    item.notification_type === "TRIP_INVITATION" &&
    item.payload.invitation_id === action.invitation_id &&
    item.payload.invitation_status !== "PENDING"
  );
  return { action: revoked || resolved ? null : action, failed, refresh };
}
