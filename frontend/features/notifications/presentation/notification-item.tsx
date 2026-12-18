"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";

import type {
  Notification,
  TerminalTripInvitationStatus,
  TripCancelledPayload,
  TripInvitationRespondedPayload,
  TripMemberRemovedPayload,
} from "@/features/notifications/domain/types";
import { notificationTripTimeZone } from "@/features/notifications/domain/payload-parsers";
import { TimelineReminderNotification } from "@/features/notifications/presentation/timeline-reminder-notification";
import { TripInvitationNotification } from "@/features/notifications/presentation/trip-invitation-notification";
import { formatRelativeTime } from "@/shared/utils/relative-time";

function renderSimpleText(notification: Notification): string {
  const actorName = notification.actor?.display_name ?? "Someone";
  switch (notification.notification_type) {
    case "FRIEND_REQUEST":
      return `${actorName} sent you a friend request`;
    case "FRIEND_ACCEPTED":
      return `${actorName} accepted your friend request`;
    case "TRIP_INVITATION_ACCEPTED": {
      const name = (notification.payload as TripInvitationRespondedPayload).accepted_by_name ?? actorName;
      return `${name} joined your trip`;
    }
    case "TRIP_INVITATION_DECLINED": {
      const name = (notification.payload as TripInvitationRespondedPayload).declined_by_name ?? actorName;
      return `${name} declined your trip invitation`;
    }
    case "TRIP_CANCELLED": {
      const tripName = (notification.payload as TripCancelledPayload).trip_name ?? "A trip";
      return `${tripName} has been cancelled`;
    }
    case "TRIP_MEMBER_REMOVED": {
      const tripName = (notification.payload as TripMemberRemovedPayload).trip_name ?? "A trip";
      return `You were removed from ${tripName}`;
    }
    case "TRIP_INVITATION":
      // Handled by TripInvitationNotification before this function is called; never reached
      return "";
    case "TRIP_TIMELINE_REMINDER":
      // Handled by TimelineReminderNotification before this function is called; never reached
      return "";
    default: {
      const _exhaustive: never = notification.notification_type;
      void _exhaustive;
      return `${actorName} sent you a notification`;
    }
  }
}

type InvitationResponseHandler = (
  invitationId: string,
  notificationId: string,
) => Promise<TerminalTripInvitationStatus | void>;

type NotificationItemProps = {
  notification: Notification;
  onMarkRead: (id: string) => void | Promise<void>;
  onNavigate?: () => void;
  onAcceptInvitation?: InvitationResponseHandler;
  onDeclineInvitation?: InvitationResponseHandler;
};

export function NotificationItem({
  notification,
  onMarkRead,
  onNavigate,
  onAcceptInvitation,
  onDeclineInvitation,
}: NotificationItemProps) {
  if (notification.notification_type === "TRIP_INVITATION") {
    return (
      <TripInvitationNotification
        notification={notification}
        onAccept={onAcceptInvitation ?? (async () => {})}
        onDecline={onDeclineInvitation ?? (async () => {})}
      />
    );
  }

  if (notification.notification_type === "TRIP_TIMELINE_REMINDER") {
    return (
      <TimelineReminderNotification
        notification={notification}
        onMarkRead={onMarkRead}
        onNavigate={onNavigate}
      />
    );
  }

  const href = notification.notification_type === "FRIEND_REQUEST"
    ? "/friends/requests"
    : notification.notification_type === "FRIEND_ACCEPTED" ? "/friends" : null;
  const markRead = () => {
    if (!notification.is_read) void onMarkRead(notification.id);
  };
  const style = "flex w-full items-center gap-3 px-4 py-4 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 disabled:hover:bg-transparent";
  const content = (
    <>
      <span className="min-w-0 flex-1">
        <span className={notification.is_read ? "block text-sm" : "block text-sm font-semibold"}>
          {renderSimpleText(notification)}
        </span>
        <span className="mt-1 block text-[0.8125rem] text-muted-foreground">
          {!notification.is_read && "Unread · "}{formatRelativeTime(notification.created_at, notificationTripTimeZone(notification))}
        </span>
      </span>
      {href && <ChevronRight aria-hidden className="size-4 shrink-0" />}
    </>
  );

  return href ? (
    <Link
      href={href}
      className={style}
      onClick={markRead}
      onNavigate={() => {
        if (window.location.pathname === href) window.dispatchEvent(new Event("goplan:reopen-friends"));
        onNavigate?.();
      }}
    >
      {content}
    </Link>
  ) : (
    <button type="button" className={style} disabled={notification.is_read} onClick={markRead}>
      {content}
    </button>
  );
}
