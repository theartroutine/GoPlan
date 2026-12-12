"use client";

import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

import { wsManager } from "@/features/realtime/infrastructure/ws-manager";
import { useAuth } from "@/features/auth/application/auth-context";
import { bffGetTrip } from "@/features/trips/infrastructure/trips-api";
import { TripTabDataProvider } from "@/features/trips/presentation/trip-tab-data";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";
import { Spinner } from "@/shared/ui/spinner";
import { TripProvider, useTripContext } from "@/features/trips/presentation/trip-context";
import { TripTabBar } from "@/features/trips/presentation/trip-tab-bar";
import { OverviewHero } from "@/features/trips/presentation/overview-hero";
import { OverviewActionStrip } from "@/features/trips/presentation/overview-action-strip";

function TripShell({ children }: { children: React.ReactNode }) {
  const { tripId, data, loading, error, notFound, refresh } = useTripContext();

  useEffect(() => wsManager.on("trip.captain_changed", (event) => {
    if (event.trip_id === tripId) void refresh();
  }), [refresh, tripId]);

  // A handoff can land while the socket is offline. Keep open forms intact
  // when reconnecting to a trip whose captain has not changed.
  useEffect(() => {
    if (!data || loading || notFound || error) return;
    const controller = new AbortController();
    const { signal } = controller;
    const unsubscribe = wsManager.onStatusChange((status) => {
      if (status !== "connected") return;
      void bffGetTrip(tripId, signal).then((current) => {
        if (signal.aborted) return;
        const captain = current.members.find((member) => member.role === "CAPTAIN");
        const previous = data.members.find((member) => member.role === "CAPTAIN");
        if (captain?.membership_id !== previous?.membership_id) void refresh();
      }, () => {
        if (!signal.aborted) void refresh();
      });
    });
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [data, error, loading, notFound, refresh, tripId]);

  useEffect(() => wsManager.on("notification", ({ event, notification }) => {
    if (
      event !== "created" || !notification || typeof notification !== "object" ||
      !("notification_type" in notification) || notification.notification_type !== "TRIP_MEMBER_REMOVED" ||
      !("payload" in notification)
    ) return;
    const { payload } = notification;
    if (payload && typeof payload === "object" && "trip_id" in payload && payload.trip_id === tripId) {
      // Unmount private previews and recheck membership with the server.
      void refresh();
    }
  }), [refresh, tripId]);

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <Spinner />
      </div>
    );
  }
  if (notFound) {
    return (
      <div className="p-6 text-center">
        <p className="text-muted-foreground">
          Trip not found or you are not a member.
        </p>
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="p-6 text-center">
        <p role="alert" className="text-sm text-destructive">{error ?? "Something went wrong."}</p>
        <button type="button" className="min-h-11 text-sm underline" onClick={() => void refresh()}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <TripPreviewProvider>
      <TripTabDataProvider>
        <TripContent>{children}</TripContent>
      </TripTabDataProvider>
    </TripPreviewProvider>
  );
}

function TripContent({ children }: { children: React.ReactNode }) {
  const { tripId, data, refresh } = useTripContext();
  const [mounted, setMounted] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    setMounted(true); // eslint-disable-line react-hooks/set-state-in-effect
  }, []);

  if (!data) return null;
  const isOverview = pathname.endsWith("/overview");
  const isChat = pathname.endsWith("/chat");
  const portalTarget = mounted ? document.getElementById("trip-nav-portal") : null;

  const TAB_TITLES: Record<string, string> = {
    timeline: "Timeline",
    expenses: "Expenses",
    memories: "Memories",
  };
  const tabTitle = TAB_TITLES[pathname.split("/").pop() ?? ""];

  if (isChat) {
    return (
      <>
        {portalTarget && createPortal(<TripTabBar />, portalTarget)}
        <h1 className="sr-only">Chat</h1>
        <div className="flex h-full min-h-0 flex-col">{children}</div>
      </>
    );
  }

  if (isOverview) {
    const { trip, my_membership } = data;
    return (
      <>
        {portalTarget && createPortal(<TripTabBar />, portalTarget)}
        <div>
          <OverviewHero
            tripName={trip.name}
            destination={trip.destination}
            coverImageUrl={trip.cover_image_url}
            status={trip.status}
          />
          <OverviewActionStrip
            tripId={tripId}
            role={my_membership.role}
            status={trip.status}
            refresh={refresh}
          />
          <div className="px-4 pb-6 pt-2 sm:px-6 sm:pb-8">
            {children}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {portalTarget && createPortal(<TripTabBar />, portalTarget)}
      <div>
        {pathname.endsWith("/photos") && <h1 className="sr-only">Photos</h1>}
        {tabTitle && (
          <div className="px-4 pt-5 pb-1 sm:px-6">
            <h1 className="text-xl font-semibold tracking-tight">{tabTitle}</h1>
          </div>
        )}
        <div className="px-4 pb-4 pt-3 sm:px-6 sm:pb-6">
          {children}
        </div>
      </div>
    </>
  );
}

export function TripLayoutClient({
  tripId,
  children,
}: {
  tripId: string;
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  return (
    <TripProvider key={`${user?.id}:${tripId}`} tripId={tripId}>
      <TripShell>{children}</TripShell>
    </TripProvider>
  );
}
