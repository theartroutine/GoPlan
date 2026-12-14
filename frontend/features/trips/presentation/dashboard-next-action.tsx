import { ArrowRight, CalendarDays, Mail, Route, WalletCards } from "lucide-react";
import Link from "next/link";

import { useNotifications } from "@/features/notifications/application/notifications-context";
import { NotificationDropdown } from "@/features/notifications/presentation/notification-dropdown";
import { useDashboardAction } from "@/features/trips/application/use-dashboard-action";
import { formatDateOnly } from "@/features/trips/domain/date-only";
import type { DashboardAction } from "@/features/trips/domain/types";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { buildDayHref } from "./timeline-url-state";

function describe(action: DashboardAction) {
  switch (action.kind) {
    case "activity": {
      const start = new Date(action.starts_at);
      const zone = { timeZone: action.timezone };
      const time = start.toLocaleTimeString("en-GB", {
        ...zone, hour: "2-digit", minute: "2-digit", timeZoneName: "shortOffset",
      });
      const params = new URLSearchParams({ day: action.day_id, activity: action.activity_id });
      return {
        icon: CalendarDays, label: `Next activity · ${time}`, title: action.title,
        month: start.toLocaleDateString("en-US", { ...zone, month: "short" }),
        day: start.toLocaleDateString("en-US", { ...zone, day: "numeric" }),
        href: `/trips/${action.trip_id}/timeline?${params}`, cta: "View timeline",
      };
    }
    case "ongoing": {
      const path = `/trips/${action.trip_id}/timeline`;
      return {
        icon: Route, label: "Ongoing trip", cta: action.day_id ? "View today’s timeline" : "View timeline",
        href: action.day_id ? buildDayHref(path, "", action.day_id) : path,
      };
    }
    case "invitation":
      return { icon: Mail, label: "Trip invitation", cta: "Open notifications", href: null };
    case "receipt":
    case "send":
      return {
        icon: WalletCards, label: action.kind === "receipt" ? "Check for an incoming payment" : "Payment to send",
        href: "/payments", cta: "Review payments",
      };
    case "planning":
      return {
        icon: CalendarDays, label: `Planning · ${action.start_date.slice(0, 4)}`, cta: "View trip", href: `/trips/${action.trip_id}`,
        month: formatDateOnly(action.start_date, { month: "short" }),
        day: formatDateOnly(action.start_date, { day: "numeric" }),
      };
  }
}

export function DashboardNextAction() {
  const { notifications, fetchNotifications } = useNotifications();
  const { action, failed, refresh } = useDashboardAction(notifications);
  if (failed) {
    return (
      <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border px-4 text-sm">
        Couldn’t load the next action.
        <Button variant="link" className="h-11" onClick={refresh}>Retry</Button>
      </div>
    );
  }
  if (!action) return null;

  const { icon: Icon, label, title, month, day, href, cta } = describe(action);
  const style = "mb-6 grid w-full grid-cols-[auto_1fr] @max-[18rem]/trips:grid-cols-1 items-center gap-x-3 gap-y-1 rounded-lg bg-muted p-4 text-left hover:ring-1 hover:ring-foreground sm:p-6 focus-visible:outline-2 focus-visible:outline-offset-2 sm:grid-cols-[auto_1fr_auto]";
  const content = (
    <>
      {month ? (
        <span className="w-12 overflow-hidden rounded-lg border bg-background text-center">
          <span className="block bg-primary py-0.5 text-xs font-semibold uppercase text-primary-foreground">{month}</span>
          <span className="block text-xl font-semibold">{day}</span>
        </span>
      ) : (
        <span className="grid size-12 place-items-center @max-[18rem]/trips:hidden rounded-lg bg-background"><Icon aria-hidden className="size-5" /></span>
      )}
      <span className="min-w-0 wrap-anywhere">
        <span className="block text-sm text-muted-foreground">{label}</span>
        <span className="block text-lg leading-snug font-semibold sm:text-[1.375rem]">{title ?? action.trip_name}</span>
        {title && <span className="block text-sm">{action.trip_name}</span>}
      </span>
      <span className="col-start-2 @max-[18rem]/trips:col-start-1 flex min-h-11 items-center gap-1 text-sm font-medium sm:col-start-3">
        {cta} <ArrowRight aria-hidden className="size-4" />
      </span>
    </>
  );

  if (href) return <Link href={href} className={style}>{content}</Link>;
  return (
    <Popover onOpenChange={(open) => { if (open) void fetchNotifications(); }}>
      <PopoverTrigger asChild>
        <button type="button" className={style}>{content}</button>
      </PopoverTrigger>
      <PopoverContent aria-label="Notifications" collisionPadding={16} className="w-auto p-0 motion-reduce:animate-none!">
        <NotificationDropdown />
      </PopoverContent>
    </Popover>
  );
}
