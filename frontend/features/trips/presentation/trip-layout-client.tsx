"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

import { wsManager } from "@/features/realtime/infrastructure/ws-manager";
import { useAuth } from "@/features/auth/application/auth-context";
import { TripTabDataProvider, TripTabRefreshError } from "@/features/trips/presentation/trip-tab-data";
import { TripAccessLost, TripPreviewProvider } from "@/features/trips/presentation/trip-previews";
import { TripDraftsProvider } from "@/features/trips/presentation/trip-drafts";
import { Spinner } from "@/shared/ui/spinner";
import { TripProvider, useTripContext } from "@/features/trips/presentation/trip-context";
import { TripAttentionProvider } from "./trip-attention";
import { TripChatContinuityProvider } from "@/features/chat/presentation/trip-chat-continuity";
import { TripGlobalHeader } from "@/features/shell/presentation/trip-global-header";
import { TripViewport } from "./trip-viewport";
import { secondaryTripLabel, TripTabBar } from "@/features/trips/presentation/trip-tab-bar";
import { OverviewRulerProvider } from "./overview-day-ruler-state";
import { canManageTrip } from "../domain/trip-permissions";
import { OverviewActionStrip } from "./overview-action-strip";
import { OverviewHero } from "@/features/trips/presentation/overview-hero";

function TripShell({ children }: { children: React.ReactNode }) {
  const { tripId, data, loading, error, notFound, accessLost, refresh } = useTripContext();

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
      <main id="main-content" tabIndex={-1} className="overflow-y-auto px-4 py-12 text-center">
        <h1 className="text-2xl font-semibold">Trip unavailable</h1>
        <p className="mt-3 text-muted-foreground">Trip not found or you are not a member.</p>
        <Link href="/" prefetch={false} className="mt-6 inline-flex min-h-11 items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90">
          Back to dashboard
        </Link>
      </main>
    );
  }
  if (accessLost && !error) return <TripAccessLost />;
  if (!data) {
    return (
      <TripStatus>
        <p role="alert" className="text-sm text-destructive">{error ?? "Something went wrong."}</p>
        <button type="button" className="min-h-11 text-sm underline" onClick={() => void refresh()}>
          Retry
        </button>
      </TripStatus>
    );
  }

  return (
    <TripPreviewProvider key={`${data.my_membership.role}:${data.my_membership.joined_at}`} onRoleDenied={refresh}>
      <TripTabDataProvider>
        <TripAttentionProvider>
          <TripChatContinuityProvider>
            <OverviewRulerProvider>
              <TripDraftsProvider>
                <TripContent>{children}</TripContent>
              </TripDraftsProvider>
            </OverviewRulerProvider>
          </TripChatContinuityProvider>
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
  const pathname = usePathname();
  if (!data) return null;
  const { trip, my_membership } = data;
  const canManage = pathname.endsWith("/overview") && my_membership.status === "ACTIVE"
    && canManageTrip(my_membership.role, trip.status);
  return (
    <>
      <TripGlobalHeader
        tripId={tripId}
        name={trip.name}
        status={trip.status}
        startDate={trip.start_date}
        endDate={trip.end_date}
        management={canManage ? (
          <OverviewActionStrip tripId={tripId} role={my_membership.role} status={trip.status} refresh={refresh} />
        ) : undefined}
        secondaryLabel={secondaryTripLabel(pathname.split("/")[3])}
      />
      <div className="trip-workspace group/workspace flex min-h-0 min-w-0 flex-1 flex-col @rail/trip:flex-row">
        <TripTabBar />
        <TripViewport path={pathname}>
          <TripPage>{children}</TripPage>
        </TripViewport>
      </div>
    </>
  );
}

function TripPage({ children }: { children: React.ReactNode }) {
  const { data } = useTripContext();
  const pathname = usePathname();
  if (!data) return null;
  const isOverview = pathname.endsWith("/overview");
  const isChat = pathname.endsWith("/chat");

  const TAB_TITLES: Record<string, string> = {
    expenses: "Expenses",
    memories: "Memories",
  };
  const tabTitle = TAB_TITLES[pathname.split("/").pop() ?? ""];

  if (pathname.endsWith("/timeline")) return <div>{children}</div>;
  if (pathname.endsWith("/checklist") || pathname.endsWith("/documents")) {
    return (
      <div className="@container/tool mx-auto w-full max-w-[1064px] px-4 pt-3 pb-10 sm:px-6 lg:px-8 @rail/trip:pt-6">
        {children}
      </div>
    );
  }

  if (isChat) {
    return (
      <>
        <h1 className="sr-only">Chat</h1>
        <div className="flex h-full min-h-0 flex-col">{children}</div>
      </>
    );
  }

  if (isOverview) {
    const { trip } = data;
    return (
      <div>
        <OverviewHero
          tripName={trip.name}
          destination={trip.destination}
          coverImageUrl={trip.cover_image_url}
          status={trip.status}
        />
        {children}
      </div>
    );
  }

  return (
    <div>
      {pathname.endsWith("/photos") && <h1 className="sr-only">Photos</h1>}
      {tabTitle && (
        <div className="px-4 pt-5 pb-1 sm:px-6">
          <h1 className="trip-page-title">{tabTitle}</h1>
        </div>
      )}
      <div className="px-4 pb-4 pt-3 sm:px-6 sm:pb-6">
        {children}
      </div>
    </div>
  );
}

function TripStatus({ children }: { children: React.ReactNode }) {
  return (
    <main id="main-content" tabIndex={-1} className="overflow-y-auto p-6 text-center">
      <Link href="/" prefetch={false} aria-label="Back to dashboard" className="mb-4 inline-flex min-h-11 items-center text-sm underline">
        Back to dashboard
      </Link>
      {children}
    </main>
  );
}

function TripLoading() {
  return <TripStatus><div className="flex justify-center py-20"><Spinner /></div></TripStatus>;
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
