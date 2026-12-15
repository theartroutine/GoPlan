"use client";

import { useState } from "react";

import type {
  Notification,
  TripInvitationStatus,
} from "@/features/notifications/domain/types";
import { parseTripInvitationPayload } from "@/features/notifications/domain/payload-parsers";
import { getApiErrorCode } from "@/shared/http/api-errors";
import { Button } from "@/shared/ui/button";
import { formatRelativeTime } from "@/shared/utils/relative-time";

type Props = {
  notification: Notification;
  onAccept: (invitationId: string, notificationId: string) => Promise<void>;
  onDecline: (invitationId: string, notificationId: string) => Promise<void>;
};

const RESOLVED_STATUS_LABELS: Record<
  Exclude<TripInvitationStatus, "PENDING">,
  string
> = {
  ACCEPTED: "✓ You joined the trip",
  DECLINED: "Invitation declined",
  CANCELLED: "Invitation cancelled",
};

export function TripInvitationNotification({ notification, onAccept, onDecline }: Props) {
  const [loading, setLoading] = useState<"accept" | "decline" | null>(null);
  const [localStatus, setLocalStatus] = useState<Exclude<TripInvitationStatus, "PENDING"> | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const payload = parseTripInvitationPayload(notification.payload);
  const actorName = notification.actor?.display_name ?? "Someone";

  if (!payload) {
    return (
      <div className="px-4 py-3 text-sm text-muted-foreground">
        Trip invitation (details unavailable)
      </div>
    );
  }

  const invitationId = payload.invitation_id;
  const status =
    payload.invitation_status === "PENDING"
      ? (localStatus ?? payload.invitation_status)
      : payload.invitation_status;

  async function handleAccept() {
    setLoading("accept");
    setActionError(null);
    try {
      await onAccept(invitationId, notification.id);
      setLocalStatus("ACCEPTED");
    } catch (error) {
      if (getApiErrorCode(error) === "INVITATION_CANCELLED") setLocalStatus("CANCELLED");
      else setActionError("Failed to accept invitation. Please try again.");
    } finally {
      setLoading(null);
    }
  }

  async function handleDecline() {
    setLoading("decline");
    setActionError(null);
    try {
      await onDecline(invitationId, notification.id);
      setLocalStatus("DECLINED");
    } catch (error) {
      if (getApiErrorCode(error) === "INVITATION_CANCELLED") setLocalStatus("CANCELLED");
      else setActionError("Failed to decline invitation. Please try again.");
    } finally {
      setLoading(null);
    }
  }

  return (
    <div className="px-4 py-4">
      <p className="text-sm leading-snug">
        <span className="font-medium">{actorName}</span> invited you to join a trip
      </p>
      <p className="mt-0.5 text-sm font-semibold text-primary">{payload.trip_name}</p>
      <p className="text-[0.8125rem] text-muted-foreground">
        {payload.destination} · {payload.start_date}
        {payload.end_date !== payload.start_date && ` → ${payload.end_date}`}
      </p>
      <p className="mt-1 text-[0.8125rem] text-muted-foreground">
        {!notification.is_read && "Unread · "}{formatRelativeTime(notification.created_at)}
      </p>
      {status !== "PENDING" ? (
        <p className="mt-2 text-[0.8125rem] text-muted-foreground">
          {RESOLVED_STATUS_LABELS[status]}
        </p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              className="min-h-11 flex-1 text-sm"
              disabled={loading !== null}
              onClick={handleAccept}
            >
              {loading === "accept" ? "Accepting…" : "Accept"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="min-h-11 flex-1 text-sm"
              disabled={loading !== null}
              onClick={handleDecline}
            >
              {loading === "decline" ? "Declining…" : "Decline"}
            </Button>
          </div>
          {actionError && (
            <p role="alert" className="mt-1 text-sm text-destructive">{actionError}</p>
          )}
        </>
      )}
    </div>
  );
}
