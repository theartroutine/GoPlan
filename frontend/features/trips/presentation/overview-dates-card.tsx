import { CalendarDays } from "lucide-react";

import { formatDateOnly } from "@/features/trips/domain/date-only";
import {
  getTripCountdownState,
  type TripCountdownState,
} from "@/features/trips/domain/trip-countdown";
import type { TripStatus } from "@/features/trips/domain/types";

type Props = {
  start: string;
  end: string;
  status: TripStatus;
  today: string;
};

function pluralizeDays(n: number): string {
  return n === 1 ? "day" : "days";
}

function countdownLabel(state: TripCountdownState): string {
  switch (state.kind) {
    case "future":
      return `Scheduled start in ${state.daysUntilStart} ${pluralizeDays(state.daysUntilStart)}`;
    case "in_progress":
      return "Trip in progress";
    case "planning":
      return "Still planning";
    case "completed":
      return "Trip completed";
    case "cancelled":
      return "Trip cancelled";
  }
}

export function OverviewDatesCard({ start, end, status, today }: Props) {
  const state = getTripCountdownState({ start, status, today });
  const firstDate = formatDateOnly(start, {
    month: "short", day: "numeric", year: start.slice(0, 4) !== end.slice(0, 4) ? "numeric" : undefined,
  });
  const lastDate = formatDateOnly(end, { month: "short", day: "numeric", year: "numeric" });

  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground tabular-nums">
      <span className="inline-flex items-center gap-2 font-medium text-foreground">
        <CalendarDays aria-hidden="true" className="size-[18px] shrink-0" />
        {start === end ? lastDate : `${firstDate} – ${lastDate}`}
      </span>
      <span className={status === "ONGOING" ? "sr-only" : "sr-only @xl/overview:not-sr-only"}>{countdownLabel(state)}</span>
    </p>
  );
}
