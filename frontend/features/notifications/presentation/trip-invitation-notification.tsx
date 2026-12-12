"use client";

import { useState } from "react";

import type {
  Notification,
  TripInvitationStatus,
} from "@/features/notifications/domain/types";
import { parseTripInvitationPayload } from "@/features/notifications/domain/payload-parsers";
import { Button } from "@/shared/ui/button";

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
  const [localStatus, setLocalStatus] = useState<"ACCEPTED" | "DECLINED" | null>(null);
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
    } catch {
      setActionError("Failed to accept invitation. Please try again.");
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
    } catch {
      setActionError("Failed to decline invitation. Please try again.");
    } finally {
      setLoading(null);
    }
  }

  return (
    <div className={`px-4 py-3 ${notification.is_read ? "opacity-70" : "border-l-2 border-primary"}`}>
      <div className="flex items-start gap-3">
        {!notification.is_read && (
          <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-blue-500" />
        )}
        <div className={`min-w-0 flex-1 ${notification.is_read ? "pl-5" : ""}`}>
          <p className="text-sm leading-snug">
            <span className="font-medium">{actorName}</span> invited you to join a trip
          </p>
          <p className="mt-0.5 text-sm font-semibold text-primary">{payload.trip_name}</p>
          <p className="text-xs text-muted-foreground">
            📍 {payload.destination} · {payload.start_date} → {payload.end_date}
          </p>

          {status !== "PENDING" ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {RESOLVED_STATUS_LABELS[status]}
            </p>
          ) : (
            <>
              <div className="mt-2 flex gap-2">
                <Button
                  size="sm"
                  className="h-7 flex-1 text-xs any-pointer-coarse:min-h-11"
                  disabled={loading !== null}
                  onClick={handleAccept}
                >
                  {loading === "accept" ? "..." : "Accept"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 flex-1 text-xs any-pointer-coarse:min-h-11"
                  disabled={loading !== null}
                  onClick={handleDecline}
                >
                  {loading === "decline" ? "..." : "Decline"}
                </Button>
              </div>
              {actionError && (
                <p className="mt-1 text-xs text-destructive">{actionError}</p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
