"use client";

import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

import { wsManager } from "@/features/realtime/infrastructure/ws-manager";
import { useAuth } from "@/features/auth/application/auth-context";
import { TripTabDataProvider, TripTabRefreshError } from "@/features/trips/presentation/trip-tab-data";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";
import { Spinner } from "@/shared/ui/spinner";
import { TripProvider, useTripContext } from "@/features/trips/presentation/trip-context";
import { OverviewAttention, TripAttentionProvider } from "./trip-attention";
import { TripTabBar } from "@/features/trips/presentation/trip-tab-bar";
import { OverviewHero } from "@/features/trips/presentation/overview-hero";
import { OverviewActionStrip } from "@/features/trips/presentation/overview-action-strip";

function TripShell({ children }: { children: React.ReactNode }) {
  const { tripId, data, loading, error, notFound, refresh } = useTripContext();

  // Drop captain controls immediately. Other members can keep typing while
  // the roster refreshes. A role change remounts the private providers below.
  const ready = !!data && !loading && !notFound;
  const isCaptain = data?.my_membership.role === "CAPTAIN";
  useEffect(() => wsManager.on("trip.captain_changed", (event) => {
    if (event.trip_id === tripId) void refresh({ background: ready && !isCaptain });
  }), [isCaptain, ready, refresh, tripId]);

  // A connection after entry means a reconnect or a late first connection.
  useEffect(() => wsManager.onStatusChange((status) => {
    if (status === "connected") void refresh({ background: ready });
  }), [ready, refresh]);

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

  if (loading) return <TripLoading />;
  if (notFound) {
    return (
      <div className="p-6 text-center">
        <p className="text-muted-foreground">
          Trip not found or you are not a member.
        </p>
      </div>
    );
  }
  if (!data) {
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
    <TripPreviewProvider key={data.my_membership.role} onRoleDenied={refresh}>
      <TripTabDataProvider>
        <TripAttentionProvider>
          <TripContent>{children}</TripContent>
        </TripAttentionProvider>
        {error && (
          <TripTabRefreshError error={error} loading={loading}
            retry={() => refresh({ background: true })} discard={() => void refresh()} />
        )}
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
          <OverviewAttention tripId={tripId} />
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

function TripLoading() {
  return <div className="flex justify-center py-20"><Spinner /></div>;
}

export function TripLayoutClient({
  tripId,
  children,
}: {
  tripId: string;
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  // Start the parallel detail and tab reads after subscription, without
  // making access to the trip depend on a healthy realtime connection.
  const [started, setStarted] = useState(() => wsManager.getStatus() === "connected");
  useEffect(() => {
    if (started) return;
    const start = () => setStarted(true);
    const timeout = window.setTimeout(start, 1200);
    const unsubscribe = wsManager.onStatusChange((status) => {
      if (status === "connected") start();
    });
    if (wsManager.getStatus() === "connected") queueMicrotask(start);
    return () => {
      window.clearTimeout(timeout);
      unsubscribe();
    };
  }, [started]);

  if (!started) return <TripLoading />;
  return (
    <TripProvider key={`${user?.id}:${tripId}`} tripId={tripId}>
      <TripShell>{children}</TripShell>
    </TripProvider>
  );
}
