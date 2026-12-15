import type {
  CreateActivityPayload,
  CreateCustomTypePayload,
  CreateSectionPayload,
  CreateTripPayload,
  CreateTripResponse,
  DashboardAction,
  InvitableFriend,
  PatchActivityPayload,
  PatchCustomTypePayload,
  PatchSectionPayload,
  TimelineActivity,
  TimelineCustomTypeMeta,
  TimelineResponse,
  TimelineSection,
  UpdateActivityStatusPayload,
  TripDetail,
  TripCloseOut,
  TripDetailResponse,
  TripInvitation,
  TripListResponse,
  TripStatus,
  UpdateTripPayload,
} from "@/features/trips/domain/types";
import axios from "axios";

import { clearOfflineTrip } from "@/shared/offline/session";
import { bff } from "@/shared/http/bff-client";
import { LONG_TRANSFER_TIMEOUT_MS } from "@/shared/http/timeouts";

export async function bffDashboardAction(signal: AbortSignal) {
  const { data } = await bff.get<{ action: DashboardAction | null }>("/api/trips/next-action", {
    signal,
    suppressThrottleToast: true,
  });
  return data.action;
}

export async function bffListTrips(
  params: { cursor?: string; q?: string; status?: TripStatus } = {},
  signal?: AbortSignal,
): Promise<TripListResponse> {
  const res = await bff.get<TripListResponse>("/api/trips", {
    params,
    signal,
    suppressThrottleToast: true,
  });
  const terminal = res.data.results.filter(({ status }) => status === "COMPLETED" || status === "CANCELLED");
  await Promise.all(terminal.map(({ id }) => clearOfflineTrip(id)));
  return res.data;
}

// Write helpers take an optional retry key; reuse it when retrying the same action.
export async function bffCreateTrip(payload: CreateTripPayload, requestId?: string): Promise<CreateTripResponse> {
  const res = await bff.post<CreateTripResponse>("/api/trips", { ...payload, ...(requestId && { request_id: requestId }) });
  return res.data;
}

export async function bffGetTrip(tripId: string, signal?: AbortSignal): Promise<TripDetailResponse> {
  const res = await bff.get<TripDetailResponse>(`/api/trips/${tripId}`, { signal });
  const { trip, my_membership } = res.data;
  if (trip.status === "COMPLETED" || trip.status === "CANCELLED" || my_membership.status !== "ACTIVE") {
    await clearOfflineTrip(tripId);
  }
  return res.data;
}

export async function bffUpdateTrip(tripId: string, payload: UpdateTripPayload): Promise<{ trip: TripDetail }> {
  const res = await bff.patch<{ trip: TripDetail }>(`/api/trips/${tripId}`, payload);
  return res.data;
}

export async function bffGetInvitations(tripId: string, signal?: AbortSignal): Promise<{ invitations: TripInvitation[] }> {
  const res = await bff.get<{ invitations: TripInvitation[] }>(`/api/trips/${tripId}/invitations`, { signal, suppressThrottleToast: true });
  return res.data;
}

export async function bffSendInvitations(
  tripId: string,
  inviteeIds: string[],
  requestId?: string,
): Promise<{ invitations: TripInvitation[] }> {
  const res = await bff.post<{ invitations: TripInvitation[] }>(`/api/trips/${tripId}/invitations`, {
    invitee_ids: inviteeIds,
    ...(requestId && { request_id: requestId }),
  });
  return res.data;
}

export async function bffGetInvitableFriends(tripId: string): Promise<{ users: InvitableFriend[] }> {
  const res = await bff.get<{ users: InvitableFriend[] }>(`/api/trips/${tripId}/invitations/invitable-friends`);
  return res.data;
}

export async function bffCancelInvitation(tripId: string, invitationId: string): Promise<TripInvitation> {
  const res = await bff.post<{ invitation: TripInvitation }>(`/api/trips/${tripId}/invitations/${invitationId}/cancel`);
  return res.data.invitation;
}

export async function bffAcceptInvitation(invitationId: string): Promise<void> {
  await bff.post(`/api/invitations/${invitationId}/accept`);
}

export async function bffDeclineInvitation(invitationId: string): Promise<void> {
  await bff.post(`/api/invitations/${invitationId}/decline`);
}

export async function bffStartTrip(tripId: string, requestId?: string): Promise<void> {
  await bff.post(`/api/trips/${tripId}/start`, requestId ? { request_id: requestId } : undefined);
}

export async function bffGetTripCloseOut(tripId: string, signal: AbortSignal): Promise<TripCloseOut> {
  const { data } = await bff.get<TripCloseOut>(`/api/trips/${tripId}/close-out`, { signal });
  return data;
}

export async function bffCompleteTrip(tripId: string, revision?: string): Promise<void> {
  await bff.post(`/api/trips/${tripId}/complete`, revision === undefined ? undefined : { expected_revision: revision });
  await clearOfflineTrip(tripId);
}

export async function bffCancelTrip(tripId: string): Promise<void> {
  await bff.post(`/api/trips/${tripId}/cancel`);
  await clearOfflineTrip(tripId);
}

export async function bffRemoveMember(tripId: string, userId: string): Promise<void> {
  await bff.delete(`/api/trips/${tripId}/members/${userId}`);
}

export async function bffLeaveTrip(tripId: string): Promise<void> {
  await bff.post(`/api/trips/${tripId}/leave`);
  await clearOfflineTrip(tripId);
}

export async function bffGetTimeline(tripId: string, signal?: AbortSignal): Promise<TimelineResponse> {
  const res = await bff.get<TimelineResponse>(`/api/trips/${tripId}/timeline`, { signal });
  return res.data;
}

// -------- Timeline mutations (Phase 2) --------

export async function bffCreateTimelineSection(
  tripId: string,
  payload: CreateSectionPayload,
): Promise<{ section: TimelineSection }> {
  const res = await bff.post<{ section: TimelineSection }>(
    `/api/trips/${tripId}/timeline/sections`,
    payload,
  );
  return res.data;
}

export async function bffPatchTimelineSection(
  tripId: string,
  sectionId: string,
  payload: PatchSectionPayload,
): Promise<{ section: TimelineSection }> {
  const res = await bff.patch<{ section: TimelineSection }>(
    `/api/trips/${tripId}/timeline/sections/${sectionId}`,
    payload,
  );
  return res.data;
}

export async function bffDeleteTimelineSection(
  tripId: string,
  sectionId: string,
): Promise<void> {
  await bff.delete(`/api/trips/${tripId}/timeline/sections/${sectionId}`);
}

export async function bffCreateTimelineActivity(
  tripId: string,
  sectionId: string,
  payload: CreateActivityPayload,
  requestId?: string,
): Promise<{ activity: TimelineActivity }> {
  const res = await bff.post<{ activity: TimelineActivity }>(
    `/api/trips/${tripId}/timeline/sections/${sectionId}/activities`,
    { ...payload, ...(requestId && { request_id: requestId }) },
  );
  return res.data;
}

export async function bffPatchTimelineActivity(
  tripId: string,
  activityId: string,
  payload: PatchActivityPayload,
): Promise<{ activity: TimelineActivity }> {
  const res = await bff.patch<{ activity: TimelineActivity }>(
    `/api/trips/${tripId}/timeline/activities/${activityId}`,
    payload,
  );
  return res.data;
}

export async function bffDeleteTimelineActivity(
  tripId: string,
  activityId: string,
): Promise<void> {
  await bff.delete(`/api/trips/${tripId}/timeline/activities/${activityId}`);
}

export async function bffUpdateTimelineActivityStatus(
  tripId: string,
  activityId: string,
  payload: UpdateActivityStatusPayload,
): Promise<{ activity_id: string; status: TimelineActivity["status"] }> {
  const res = await bff.post<{ activity_id: string; status: TimelineActivity["status"] }>(
    `/api/trips/${tripId}/timeline/activities/${activityId}/status`,
    payload,
  );
  return res.data;
}

export async function bffCreateTimelineCustomType(
  tripId: string,
  payload: CreateCustomTypePayload,
): Promise<{ custom_type: TimelineCustomTypeMeta }> {
  const res = await bff.post<{ custom_type: TimelineCustomTypeMeta }>(
    `/api/trips/${tripId}/timeline/custom-types`,
    payload,
  );
  return res.data;
}

export async function bffPatchTimelineCustomType(
  tripId: string,
  typeId: string,
  payload: PatchCustomTypePayload,
): Promise<{ custom_type: TimelineCustomTypeMeta }> {
  const res = await bff.patch<{ custom_type: TimelineCustomTypeMeta }>(
    `/api/trips/${tripId}/timeline/custom-types/${typeId}`,
    payload,
  );
  return res.data;
}

export async function bffDeleteTimelineCustomType(
  tripId: string,
  typeId: string,
): Promise<void> {
  await bff.delete(`/api/trips/${tripId}/timeline/custom-types/${typeId}`);
}

export function extractBffErrorDetail(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const detail: unknown = error.response?.data?.detail;
    if (typeof detail === "string" && detail.length > 0) return detail;
  }
  return fallback;
}

export async function bffUploadTripCover(file: File): Promise<string> {
  const formData = new FormData();
  formData.append("file", file);
  // Use bff.postForm so axios sets Content-Type: multipart/form-data, overriding
  // the instance default of application/json. The XHR adapter then removes the
  // header and lets the browser attach the correct multipart boundary.
  // Using bff also ensures the rolling X-Access-Token response header is captured.
  const res = await bff.postForm<{ url: string }>("/api/trips/cover-upload", formData, {
    timeout: LONG_TRANSFER_TIMEOUT_MS,
  });
  return res.data.url;
}
