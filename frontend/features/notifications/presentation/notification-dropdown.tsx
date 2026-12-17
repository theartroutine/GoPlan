"use client";

import { useRouter } from "next/navigation";

import { bffAcceptInvitation, bffDeclineInvitation } from "@/features/trips/infrastructure/trips-api";
import { isAnsweredElsewhereConflict } from "@/features/notifications/application/invitation-conflict";
import { useNotifications } from "@/features/notifications/application/notifications-context";
import type { TerminalTripInvitationStatus } from "@/features/notifications/domain/types";
import { NotificationItem } from "@/features/notifications/presentation/notification-item";
import { ListReadError } from "@/shared/ui/list-read-state";
import { Spinner } from "@/shared/ui/spinner";

export function NotificationDropdown({ onNavigate }: { onNavigate?: () => void }) {
  const {
    unreadCount,
    notifications,
    isLoading,
    listError,
    fetchNotifications,
    hasMore,
    isListLoaded,
    loadMore,
    markRead,
    markAllRead,
    confirmTripInvitationStatus,
    syncTripInvitationStatus,
  } = useNotifications();
  const router = useRouter();

  // Another session may have answered first. Show what the server recorded
  // instead of guessing from the conflict code, and leave read state alone.
  async function resolveConflict(
    error: unknown,
    notificationId: string,
  ): Promise<TerminalTripInvitationStatus> {
    if (!isAnsweredElsewhereConflict(error)) throw error;
    const status = await syncTripInvitationStatus(notificationId);
    if (!status) throw error;
    if (status === "ACCEPTED") router.refresh();
    return status;
  }

  async function handleAcceptInvitation(invitationId: string, notificationId: string) {
    try {
      await bffAcceptInvitation(invitationId);
    } catch (error) {
      return resolveConflict(error, notificationId);
    }
    confirmTripInvitationStatus(notificationId, "ACCEPTED");
    void markRead(notificationId);
    router.refresh();
    return "ACCEPTED" as const;
  }

  async function handleDeclineInvitation(invitationId: string, notificationId: string) {
    try {
      await bffDeclineInvitation(invitationId);
    } catch (error) {
      return resolveConflict(error, notificationId);
    }
    confirmTripInvitationStatus(notificationId, "DECLINED");
    void markRead(notificationId);
    return "DECLINED" as const;
  }

  const canMarkAllRead =
    unreadCount > 0 || notifications.some((notification) => !notification.is_read);

  return (
    <div className="flex max-h-[var(--radix-popover-content-available-height)] w-[calc(100vw-2rem)] max-w-96 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-x-3 border-b px-4 py-2">
        <h2 className="py-2 text-lg font-semibold">Notifications</h2>
        {canMarkAllRead && (
          <button
            type="button"
            className="min-h-11 rounded-lg text-sm font-medium underline underline-offset-4"
            onClick={() => void markAllRead()}
          >
            Mark all read
          </button>
        )}
      </div>

      <div className="max-h-[min(32rem,65dvh)] divide-y overflow-y-auto overscroll-contain wrap-anywhere">
        {isLoading && !notifications.length && (
          <div className="flex items-center justify-center py-8">
            <Spinner className="h-5 w-5" />
          </div>
        )}

        {isListLoaded && !isLoading && !listError && !hasMore && notifications.length === 0 && (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">
            No notifications yet
          </p>
        )}

        {notifications.map((notification) => (
          <NotificationItem
            key={notification.id}
            notification={notification}
            onMarkRead={markRead}
            onNavigate={onNavigate}
            onAcceptInvitation={handleAcceptInvitation}
            onDeclineInvitation={handleDeclineInvitation}
          />
        ))}

        {listError ? (
          <div className="p-2">
            <ListReadError
              failure={listError.reason}
              message={listError.more ? "Could not load more notifications." : "Could not load notifications."}
              retry={listError.more ? loadMore : fetchNotifications}
            />
          </div>
        ) : isLoading && notifications.length > 0 ? (
          <p role="status" className="p-3 text-center text-sm text-muted-foreground">Loading notifications...</p>
        ) : hasMore && (
          <div className="border-t px-4 py-2">
            <button
              type="button"
              className="min-h-11 w-full text-center text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
              onClick={() => void loadMore()}
            >
              Load more
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
