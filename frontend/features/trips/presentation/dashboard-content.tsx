"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

import { useAuth } from "@/features/auth/application/auth-context";
import { useDashboardTrips, useLastDashboardJoin } from "@/features/trips/application/use-dashboard-trips";
import type { TripStatus } from "@/features/trips/domain/types";
import {
  DASHBOARD_FILTER_TABS,
  dashboardHref,
  getDashboardFilterStatus,
} from "@/features/trips/presentation/dashboard-trip-filters";
import { DashboardNextAction } from "@/features/trips/presentation/dashboard-next-action";
import { TripCard } from "@/features/trips/presentation/trip-card";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Spinner } from "@/shared/ui/spinner";

export function DashboardContent() {
  const { user } = useAuth();
  const lastJoin = useLastDashboardJoin();
  const searchParams = useSearchParams();
  const status = getDashboardFilterStatus(searchParams.get("status"));
  const query = searchParams.get("q")?.trim() ?? "";

  if (!user) return null;

  return (
    <div key={user.id} className="global-workspace @container/trips mx-auto max-w-[1000px] px-4 py-6 sm:px-8 sm:py-10">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl leading-snug font-semibold tracking-tight sm:text-[2rem]">My Trips</h1>
        <Button asChild className="min-h-11 rounded-lg">
          <Link href="/trips/create">+ New trip</Link>
        </Button>
      </div>

      {!status && !query && <DashboardNextAction />}

      <nav aria-label="Trip status" className="flex flex-wrap items-center justify-between border-b pb-3 sm:justify-start sm:gap-1">
        {DASHBOARD_FILTER_TABS.map((tab) => (
          <Link
            key={tab.key}
            href={dashboardHref(tab.status, query)}
            aria-current={status === tab.status ? "page" : undefined}
            className={cn(
              "min-w-11 rounded-lg px-1 py-3 text-center text-[0.8125rem] font-medium focus-visible:outline-2 sm:px-4 sm:text-sm",
              status === tab.status
                ? "bg-accent text-accent-foreground underline underline-offset-4"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            {tab.label}
          </Link>
        ))}
      </nav>

      <TripResults key={lastJoin + dashboardHref(status, query)} status={status} query={query} />
    </div>
  );
}

function TripResults({ status, query }: { status: TripStatus | null; query: string }) {
  const { trips, loading, error, unavailable, hasMore, loadPage } = useDashboardTrips(status, query);
  const results = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const focusIndex = useRef<number | null>(null);
  const focusedCard = useRef<{ card: Element; index: number } | null>(null);

  useEffect(() => {
    if (loading || focusIndex.current === null) return;
    grid.current?.querySelectorAll("a")[focusIndex.current]?.focus();
    focusIndex.current = null;
  }, [loading, trips]);

  // React sends no blur for a removed card. Hand its focus to the neighbor, or
  // to the remaining action once an emptied list settles.
  useEffect(() => {
    const focused = focusedCard.current;
    if (!focused) return;
    const cards = Array.from(grid.current?.querySelectorAll("a") ?? []);
    if (focused.card.isConnected) {
      focused.index = cards.findIndex((card) => card === focused.card);
    } else if (document.activeElement !== document.body) {
      focusedCard.current = null;
    } else {
      const target = cards[Math.min(focused.index, cards.length - 1)] ??
        results.current?.querySelector<HTMLElement>("a, button");
      target?.focus();
    }
  }, [loading, trips]);

  const empty = !loading && !error && trips.length === 0;
  if (empty && !status && !query) {
    return (
      <div ref={results} role="status" className="py-12 text-center">
        <p className="text-muted-foreground">No trips yet.</p>
        <Button asChild className="mt-4 min-h-11">
          <Link href="/trips/create">Create your first trip</Link>
        </Button>
      </div>
    );
  }

  return (
    <div ref={results}>
      {(status || query) && (
        <div className={empty ? "py-12 text-center" : undefined}>
          {empty && <p role="status" className="text-muted-foreground">No trips match your filters.</p>}
          <Button asChild variant={empty ? "outline" : "link"} className={empty ? "mt-4 min-h-11" : "min-h-11 px-0"}>
            <Link href="/">Reset filters</Link>
          </Button>
        </div>
      )}
      <div
        ref={grid}
        className="divide-y"
        onFocus={({ currentTarget, target }) => {
          const index = Array.from(currentTarget.querySelectorAll("a")).findIndex((card) => card.contains(target));
          focusedCard.current = { card: target, index };
        }}
        onBlur={() => { focusedCard.current = null; }}
      >
        {trips.map((trip, index) => (
          <TripCard key={trip.id} trip={trip} eagerImage={index === 0} />
        ))}
      </div>
      {!empty && !error && (!loading || hasMore) && (
        <p role="status" className="sr-only">
          {loading ? "Loading trips" : `${trips.length} ${trips.length === 1 ? "trip" : "trips"} loaded`}
        </p>
      )}
      {loading && !hasMore && (
        <div className="flex justify-center py-12">
          <Spinner />
        </div>
      )}
      {(error || hasMore) && (
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {!unavailable && (
            <Button
              type="button"
              variant="outline"
              className="h-11"
              aria-disabled={loading}
              aria-busy={loading}
              onClick={(event) => {
                if (loading) return;
                if (event.detail === 0) focusIndex.current = trips.length;
                loadPage();
              }}
              onBlur={() => { focusIndex.current = null; }}
            >
              {error ? "Try again" : loading ? "Loading trips..." : "Load more trips"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
