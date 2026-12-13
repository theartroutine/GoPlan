"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { canManageTrip } from "@/features/trips/domain/trip-permissions";
import { getTodayDateOnly } from "@/features/trips/domain/date-only";
import { useMinuteClock } from "./timeline-now";
import { useTripContext } from "./trip-context";
import { OverviewActionStrip } from "./overview-action-strip";
import { OverviewBudgetCard } from "./overview-budget-card";
import { OverviewDatesCard } from "./overview-dates-card";
import { OverviewDescriptionCard } from "./overview-description-card";
import { OverviewMembersCard } from "./overview-members-card";
import { OverviewNextStep } from "./overview-next-step";
import { AttentionRetry } from "./trip-attention";

export function OverviewTab() {
  const { tripId, data, refresh } = useTripContext();
  const now = useMinuteClock();
  const [managing, setManaging] = useState(false);
  if (!data) return null;

  const { trip, members, my_membership } = data;
  const canEdit = my_membership.status === "ACTIVE" && canManageTrip(my_membership.role, trip.status);
  const terminal = trip.status === "COMPLETED" || trip.status === "CANCELLED";
  const today = getTodayDateOnly(trip.timezone, now);

  return (
    <div className="@container/overview mx-auto flex w-full max-w-[1064px] flex-col gap-6 px-4 pt-1 pb-10 sm:px-6 lg:px-8 @rail/trip:gap-7 @rail/trip:pt-7">
      <div className="-order-2 @rail/trip:hidden">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <OverviewDatesCard start={trip.start_date} end={trip.end_date} status={trip.status} today={today} />
          {canEdit && (
            <button
              type="button"
              className="group inline-flex min-h-11 items-center gap-2 rounded-lg text-sm font-medium hover:underline hover:underline-offset-4"
              aria-expanded={managing}
              aria-controls={managing ? "mobile-trip-management" : undefined}
              onClick={() => setManaging(!managing)}
            >
              <ChevronDown aria-hidden className="size-4 group-aria-expanded:rotate-180 motion-safe:transition-transform" />
              Manage trip
            </button>
          )}
        </div>
        {canEdit && managing && (
          <div id="mobile-trip-management">
            <OverviewActionStrip tripId={tripId} role={my_membership.role} status={trip.status} refresh={refresh} />
          </div>
        )}
      </div>
      <div className="min-w-0 rounded-2xl bg-muted/70 px-4 pt-3 pb-5 sm:px-6 sm:pt-4 sm:pb-6 @min-[70rem]/trip:px-8 dark:bg-card">
        <div className="grid gap-y-5 @rail/trip:grid-cols-2">
          <div className="min-w-0 @rail/trip:pr-6 @min-[70rem]/trip:pr-9">
            <OverviewBudgetCard canEdit={canEdit} tripId={tripId} memberCount={members.length} />
          </div>
          <div className="min-w-0 @rail/trip:border-l @rail/trip:pl-6 @min-[70rem]/trip:pl-9">
            <OverviewMembersCard canEdit={canEdit} tripId={tripId} members={members} />
          </div>
        </div>
        <div className="mt-4">
          <OverviewDescriptionCard canEdit={canEdit} tripId={tripId} description={trip.description} />
        </div>
      </div>
      <div className={terminal ? "min-w-0" : "-order-1 min-w-0 @rail/trip:order-none"}>
        <OverviewNextStep tripId={tripId} status={trip.status} canEdit={canEdit} now={now} />
      </div>
      <AttentionRetry />
    </div>
  );
}
