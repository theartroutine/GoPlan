import type { TripRole, TripStatus } from "@/features/trips/domain/types";
import { bff } from "@/shared/http/bff-client";

export type TripAttention = {
  role: TripRole;
  status: TripStatus;
  unvoted_polls: number;
  assigned_tasks: number;
  review_proposals: number | null;
};

export async function getTripAttention(tripId: string, signal: AbortSignal) {
  return (await bff.get<TripAttention>(`/api/trips/${tripId}/attention`, { signal })).data;
}
