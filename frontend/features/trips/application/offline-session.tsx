"use client";

import { useEffect } from "react";
import { useAuth } from "@/features/auth/application/auth-context";
import { wsManager } from "@/features/realtime/infrastructure/ws-manager";
import { bffGetTrip } from "@/features/trips/infrastructure/trips-api";
import { accountId, readOffline } from "@/public/offline-store.js";
import { registerServiceWorker } from "@/shared/offline/register";
import { bindOfflineAccount, clearOfflineTrip, offlineAvailable } from "@/shared/offline/session";

export function OfflineSession() {
  const { user } = useAuth();
  useEffect(() => {
    void registerServiceWorker().catch(() => {
      // The save action checks readiness and reports unavailable storage.
    });
  }, []);

  useEffect(() => {
    if (!user || !offlineAvailable()) return;
    const controller = new AbortController();
    const { signal } = controller;
    const check = async (records: { tripId: string; membership: string }[]) => {
      for (const { tripId, membership } of records) {
        if (signal.aborted) return;
        // The HTTP client handles confirmed denials. Outages keep the copy.
        if (!/^[a-f0-9-]{36}$/i.test(tripId)) continue;
        const detail = await bffGetTrip(tripId, signal).catch(() => null);
        if (!detail || signal.aborted) continue;
        const viewer = detail.members.find((item) => item.user.id === user.id);
        // Leaving and rejoining does not restore an old membership's copies.
        if (!viewer || membership !== await accountId(viewer.membership_id)) await clearOfflineTrip(tripId);
      }
    };
    void bindOfflineAccount(user.id).then(check);

    const recheck = async (tripId?: string) => {
      const state = await readOffline().catch(() => null);
      if (!state?.owner || state.owner !== await accountId(user.id)) return;
      await check(state.records.filter((record) => !tripId || record.tripId === tripId));
    };
    const online = () => void recheck();
    window.addEventListener("online", online);
    const unsubscribe = wsManager.on("notification", ({ notification }) => {
      if (!notification || typeof notification !== "object" || !("notification_type" in notification) ||
          (notification.notification_type !== "TRIP_MEMBER_REMOVED" && notification.notification_type !== "TRIP_CANCELLED") ||
          !("payload" in notification)) return;
      const { payload } = notification;
      if (payload && typeof payload === "object" && "trip_id" in payload && typeof payload.trip_id === "string") {
        void recheck(payload.trip_id);
      }
    });
    return () => {
      controller.abort();
      unsubscribe();
      window.removeEventListener("online", online);
    };
  }, [user]);
  return null;
}
