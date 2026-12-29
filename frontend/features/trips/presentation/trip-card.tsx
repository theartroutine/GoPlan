import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { memo } from "react";

import { formatDateOnly } from "@/features/trips/domain/date-only";
import { formatTripMoneyAmount } from "@/features/trips/domain/money";
import type { TripListItem } from "@/features/trips/domain/types";
import { TripCoverImage } from "@/features/trips/presentation/trip-cover-image";

export const TripCard = memo(function TripCard({
  trip,
  eagerImage = false,
}: {
  trip: TripListItem;
  eagerImage?: boolean;
}) {
  const dateFormat = { month: "short", day: "numeric", year: "numeric" } as const;
  const start = formatDateOnly(trip.start_date, dateFormat);
  const dateRange = trip.start_date === trip.end_date
    ? start
    : `${start} – ${formatDateOnly(trip.end_date, dateFormat)}`;
  const budgetPerPerson =
    trip.budget_estimate && trip.member_count > 0
      ? formatTripMoneyAmount(parseFloat(trip.budget_estimate) / trip.member_count, trip.currency_code)
      : null;
  const destinationLabel = trip.destination || "No destination yet";

  return (
    <Link
      href={`/trips/${trip.id}`}
      className="group grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 py-4 @max-[18rem]/trips:grid-cols-[minmax(0,1fr)_auto] wrap-anywhere hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 active:bg-muted sm:gap-5 sm:py-5"
    >
      <div className="relative size-16 @max-[18rem]/trips:hidden overflow-hidden rounded-lg bg-muted sm:h-24 sm:w-36">
        <TripCoverImage
          coverUrl={trip.cover_image_url}
          alt=""
          fill
          loading={eagerImage ? "eager" : undefined}
          fetchPriority={eagerImage ? "high" : undefined}
          className="object-cover"
          sizes="(min-width: 640px) 144px, 96px"
        />
      </div>
      <div className="grid items-center gap-2 text-[0.8125rem] text-muted-foreground sm:text-sm lg:grid-cols-2 lg:gap-6">
        <div className="space-y-1">
          <p className={trip.status === "ONGOING" ? "font-semibold text-success" : undefined}>
            {trip.status[0]}{trip.status.slice(1).toLowerCase()}
          </p>
          <h2 className="text-lg leading-snug font-semibold text-foreground group-hover:underline sm:text-[1.375rem]">
            {trip.name}
          </h2>
          <p>{destinationLabel}</p>
        </div>
        <div className="space-y-1">
          <p className="text-foreground">{dateRange}</p>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            <span>{trip.member_count} member{trip.member_count !== 1 ? "s" : ""}</span>
            {budgetPerPerson && <span>~{budgetPerPerson} {trip.currency_code}/person</span>}
          </div>
        </div>
      </div>
      <ChevronRight aria-hidden className="size-5 text-muted-foreground" />
    </Link>
  );
});
