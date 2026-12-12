import { getInclusiveDateOnlySpan } from "@/features/trips/domain/date-only";
import type { TripStatus } from "@/features/trips/domain/types";

export type TripCountdownState =
  | { kind: "future"; daysUntilStart: number }
  | { kind: "planning" }
  | { kind: "in_progress" }
  | { kind: "completed" }
  | { kind: "cancelled" };

type Input = {
  start: string;
  status: TripStatus;
  today: string;
};

export function getTripCountdownState({ start, status, today }: Input): TripCountdownState {
  switch (status) {
    case "CANCELLED":
      return { kind: "cancelled" };
    case "COMPLETED":
      return { kind: "completed" };
    case "ONGOING":
      return { kind: "in_progress" };
    case "PLANNING":
      return today < start
        ? { kind: "future", daysUntilStart: getInclusiveDateOnlySpan(today, start) - 1 }
        : { kind: "planning" };
  }
}
