import type { TripRole, TripStatus } from "@/features/trips/domain/types";

export function canManageTrip(role: TripRole, status: TripStatus): boolean {
  return role === "CAPTAIN" && (status === "PLANNING" || status === "ONGOING");
}
