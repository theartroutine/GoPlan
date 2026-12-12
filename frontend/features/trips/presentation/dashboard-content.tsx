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
    <div key={user.id} className="p-4 sm:p-6">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-bold">My Trips</h1>
        <Button asChild size="sm">
          <Link href="/trips/create">+ New trip</Link>
        </Button>
      </div>

      {!status && !query && <DashboardNextAction />}

      <nav aria-label="Trip status" className="mb-4 flex flex-wrap items-center gap-1">
        {DASHBOARD_FILTER_TABS.map((tab) => (
          <Link
            key={tab.key}
            href={dashboardHref(tab.status, query)}
            aria-current={status === tab.status ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-3 text-sm font-medium transition-colors sm:py-2",
              status === tab.status
                ? "bg-accent text-accent-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            {tab.label}
          </Link>
        ))}
        {(status || query) && (
          <Button asChild variant="link" className="h-11 sm:h-9">
            <Link href="/">Reset filters</Link>
          </Button>
        )}
      </nav>

      <TripResults key={lastJoin + dashboardHref(status, query)} status={status} query={query} />
    </div>
  );
}

function TripResults({ status, query }: { status: TripStatus | null; query: string }) {
  const { trips, loading, error, unavailable, hasMore, loadPage } = useDashboardTrips(status, query);
  const grid = useRef<HTMLDivElement>(null);
  const focusIndex = useRef<number | null>(null);

  useEffect(() => {
    if (loading || focusIndex.current === null) return;
    grid.current?.querySelectorAll("a")[focusIndex.current]?.focus();
    focusIndex.current = null;
  }, [loading, trips]);

  if (!loading && !error && trips.length === 0) {
    return (
      <div role="status" className="rounded-xl border border-dashed border-border p-12 text-center">
        {status || query ? (
          <p className="text-muted-foreground">No trips match your filters.</p>
        ) : (
          <>
            <p className="text-muted-foreground">No trips yet.</p>
            <Button asChild className="mt-4">
              <Link href="/trips/create">Create your first trip</Link>
            </Button>
          </>
        )}
      </div>
    );
  }

  return (
    <>
      <div ref={grid} className="grid gap-4 sm:grid-cols-2 md:gap-5 xl:grid-cols-3">
        {trips.map((trip, index) => (
          <TripCard key={trip.id} trip={trip} eagerImage={index === 0} />
        ))}
      </div>
      {!error && (!loading || hasMore) && (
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
    </>
  );
}
