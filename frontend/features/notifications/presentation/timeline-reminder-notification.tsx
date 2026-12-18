"use client";

import { useRouter } from "next/navigation";

import type { Notification } from "@/features/notifications/domain/types";
import { notificationTripTimeZone, parseTripTimelineReminderPayload } from "@/features/notifications/domain/payload-parsers";
import { dispatchTimelineActivityFocus } from "@/features/trips/presentation/timeline-focus-events";
import { buildActivityHref } from "@/features/trips/presentation/timeline-url-state";
import { formatRelativeTime } from "@/shared/utils/relative-time";

type Props = {
  notification: Notification;
  onNavigate?: () => void;
  onMarkRead: (id: string) => void | Promise<void>;
};

export function TimelineReminderNotification({ notification, onMarkRead, onNavigate }: Props) {
  const router = useRouter();
  const payload = parseTripTimelineReminderPayload(notification.payload);

  if (!payload) {
    return (
      <div className="px-4 py-3 text-sm text-muted-foreground">
        Timeline reminder (details unavailable)
      </div>
    );
  }

  return (
    <button
      type="button"
      className="w-full px-4 py-4 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2"
      onClick={() => {
        if (!notification.is_read) {
          void onMarkRead(notification.id);
        }
        onNavigate?.();
        router.push(buildActivityHref(`/trips/${payload.trip_id}/timeline`, "", payload.activity_id), {
          scroll: false,
        });
        dispatchTimelineActivityFocus({
          tripId: payload.trip_id,
          activityId: payload.activity_id,
        });
      }}
    >
      <span className="block text-sm font-semibold leading-snug">{payload.activity_title}</span>
      <span className="mt-1 block text-sm">{payload.trip_name}</span>
      <span className="block text-[0.8125rem] text-muted-foreground">
        {payload.section_label} · {payload.activity_date} · {payload.activity_time}
      </span>
      {payload.location_label && (
        <span className="block text-[0.8125rem] text-muted-foreground">{payload.location_label}</span>
      )}
      <span className="mt-2 block text-[0.8125rem] text-muted-foreground">
        {!notification.is_read && "Unread · "}{formatRelativeTime(notification.created_at, notificationTripTimeZone(notification))}
      </span>
      <span className="mt-2 block text-sm font-medium underline underline-offset-4">View timeline</span>
    </button>
  );
}
