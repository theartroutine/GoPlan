import { bff } from "@/shared/http/bff-client";

type TransferCaptaincy = {
  captain_membership_id: string;
  target_membership_id: string;
  trip_updated_at: string;
};

export async function transferCaptaincy(tripId: string, payload: TransferCaptaincy) {
  const response = await bff.post<{ captain_membership_id: string }>(
    `/api/trips/${tripId}/transfer-captaincy`, payload,
  );
  return response.data;
}
