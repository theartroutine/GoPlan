"use client";

import { Bell } from "lucide-react";
import { useEffect, useEffectEvent, useId, useState } from "react";

import { useNotifications } from "@/features/notifications/application/notifications-context";
import { canOpenPush } from "@/features/notifications/application/web-push";
import { NotificationDropdown } from "@/features/notifications/presentation/notification-dropdown";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/shared/ui/popover";

export function NotificationBell() {
  const { unreadCount, fetchNotifications } = useNotifications();
  const [open, setOpen] = useState(false);
  const unreadId = useId();

  const loadInbox = useEffectEvent(() => void fetchNotifications());

  useEffect(() => {
    let active = true;
    function openInbox() {
      if (!active || location.pathname !== "/" || location.hash !== "#notifications") return;
      history.replaceState(history.state, "", "/");
      void canOpenPush().then((allowed) => {
        if (active && allowed && location.pathname === "/") {
          setOpen(true);
          loadInbox();
        }
      }).catch(() => {
        // A failed authorization check leaves the user on their home page.
      });
    }
    queueMicrotask(openInbox);
    window.addEventListener("hashchange", openInbox);
    return () => {
      active = false;
      window.removeEventListener("hashchange", openInbox);
    };
  }, []);

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (nextOpen) {
      void fetchNotifications();
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="relative inline-flex items-center justify-center rounded-md p-2 any-pointer-coarse:size-11 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label="Notifications"
          aria-describedby={unreadCount ? unreadId : undefined}
        >
          <Bell className="h-5 w-5" />
          {unreadCount > 0 && (
            <span id={unreadId} className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-xs font-semibold text-primary-foreground">
              {unreadCount > 99 ? "99+" : unreadCount}<span className="sr-only"> unread</span>
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Notifications"
        align="end"
        sideOffset={8}
        collisionPadding={16}
        className="w-auto rounded-[14px] bg-card p-0 text-foreground"
      >
        <NotificationDropdown onNavigate={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
