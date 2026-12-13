"use client";

import { TripDocuments } from "@/features/documents/trip-documents";
import type { ReactNode } from "react";

import { canManageTrip } from "@/features/trips/domain/trip-permissions";
import { OverviewBudgetCard } from "@/features/trips/presentation/overview-budget-card";
import { OverviewDatesCard } from "@/features/trips/presentation/overview-dates-card";
import { OverviewDescriptionCard } from "@/features/trips/presentation/overview-description-card";
import { OverviewMembersCard } from "@/features/trips/presentation/overview-members-card";
import { OverviewPolls } from "@/features/trips/presentation/overview-polls";
import { OverviewNextStep } from "@/features/trips/presentation/overview-next-step";
import { getTodayDateOnly } from "@/features/trips/domain/date-only";
import { useMinuteClock } from "./timeline-now";
import { useTripContext } from "@/features/trips/presentation/trip-context";
import { useInView } from "@/shared/hooks/use-in-view";

type CardWrapperProps = {
  index: number;
  className?: string;
  fullBleed?: boolean;
  children: ReactNode;
};

function StaggerCard({ index, className, fullBleed, children }: CardWrapperProps) {
  const { ref, inView } = useInView<HTMLDivElement>({
    rootMargin: "-10% 0px",
    once: true,
  });
  return (
    <div
      ref={ref}
      data-in-view={inView}
      style={{ transitionDelay: `${index * 80}ms` }}
      className={[
        "overflow-hidden rounded-xl border border-border/60 bg-card shadow-xs transition-all duration-300",
        fullBleed ? "" : "p-4 sm:p-5",
        "opacity-0 translate-y-3 ease-[cubic-bezier(0.16,1,0.3,1)]",
        "data-[in-view=true]:opacity-100 data-[in-view=true]:translate-y-0",
        "motion-reduce:opacity-100 motion-reduce:translate-y-0 motion-reduce:transition-none",
        "hover:-translate-y-0.5 hover:shadow-md hover:border-border motion-reduce:hover:translate-y-0",
        className ?? "",
      ].join(" ")}
    >
      {children}
    </div>
  );
}

const cardOrder = {
  PLANNING: ["dates", "crew", "budget", "about"],
  ONGOING: ["dates", "crew", "about", "budget"],
  COMPLETED: ["crew", "dates", "about", "budget"],
  CANCELLED: ["dates", "about", "crew", "budget"],
} as const;

export function OverviewTab() {
  const { tripId, data } = useTripContext();
  const now = useMinuteClock();
  if (!data) return null;

  const { trip, members } = data;
  const canEdit = canManageTrip(data.my_membership.role, trip.status);
  const today = getTodayDateOnly(trip.timezone, now);
  const dates = (
    <OverviewDatesCard
      start={trip.start_date}
      end={trip.end_date}
      status={trip.status}
      today={today}
    />
  );
  const budget = (
    <OverviewBudgetCard
      canEdit={canEdit}
      tripId={tripId}
      memberCount={members.length}
    />
  );
  const about = <OverviewDescriptionCard canEdit={canEdit} tripId={tripId} description={trip.description} />;
  const crew = <OverviewMembersCard canEdit={canEdit} tripId={tripId} members={members} />;

  const cards = { dates, crew, budget, about };

  return (
    <div className="grid grid-cols-1 gap-3 sm:gap-4">
      <OverviewNextStep tripId={tripId} status={trip.status} canEdit={canEdit} now={now} />
      <TripDocuments tripId={tripId} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4">
        {cardOrder[trip.status].map((card, index) => (
          <StaggerCard
            key={card}
            index={index}
            fullBleed={card !== "about"}
            className={card === "crew" ? "sm:col-start-2 sm:row-start-1 sm:row-span-3" : ""}
          >
            {cards[card]}
          </StaggerCard>
        ))}
      </div>
      <OverviewPolls
        key={`${tripId}:${data.my_membership.role}`}
        tripId={tripId}
        terminal={trip.status === "COMPLETED" || trip.status === "CANCELLED"}
      />
    </div>
  );
}
