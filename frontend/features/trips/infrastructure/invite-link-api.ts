import { bff } from "@/shared/http/bff-client";

export type InviteLink =
  | { status: "none"; version: null }
  | { status: "expired" | "revoked"; version: string; expires_at: string }
  | { status: "active"; version: string; expires_at: string; credential: string };

export type InvitePreview = { name: string; expires_at: string; member_trip_id: string | null };

export async function getInviteLink(tripId: string, signal: AbortSignal) {
  return (await bff.get<InviteLink>(`/api/trips/${tripId}/invite-link`, { signal })).data;
}

export async function changeInviteLink(tripId: string, action: "replace" | "revoke", version: string | null) {
  return (await bff.post<InviteLink>(`/api/trips/${tripId}/invite-link`, { action, version })).data;
}

export async function previewInvite(credential: string, userId: string, signal: AbortSignal) {
  return (await bff.post<InvitePreview>("/api/invitations/link", {
    action: "preview", credential, user_id: userId,
  }, { signal })).data;
}

export async function acceptInvite(credential: string, userId: string) {
  return (await bff.post<{ trip_id: string }>("/api/invitations/link", {
    action: "accept", credential, user_id: userId,
  })).data;
}
