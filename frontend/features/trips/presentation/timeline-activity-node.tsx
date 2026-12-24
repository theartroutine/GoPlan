"use client";

import { ArrowUpRight, Bell, ChevronDown, MapPin, Phone, Ticket, UserRound, UsersRound } from "lucide-react";
import type { ReactNode } from "react";

import type { TimelineActivity, TimelineActivityStatus } from "@/features/trips/domain/types";
import { cn } from "@/shared/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { activityPlaces } from "./timeline-view-model";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";

type Props = {
  activity: TimelineActivity;
  isCurrent?: boolean;
  isHighlighted?: boolean;
  actions?: ReactNode;
  onStatusChange?: (status: TimelineActivityStatus) => void;
};

const statuses: Record<TimelineActivityStatus, string> = {
  UPCOMING: "Upcoming",
  IN_PROGRESS: "In progress",
  DONE: "Done",
  CANCELLED: "Cancelled",
};

const linkStyle = "inline-flex min-h-11 min-w-0 items-center gap-1 rounded-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-2";

function statusButtons(activity: TimelineActivity): Array<{ label: string; status: TimelineActivityStatus }> {
  const buttons: Array<{ label: string; status: TimelineActivityStatus }> = [];
  if (activity.status === "UPCOMING") {
    buttons.push({ label: "Start activity", status: "IN_PROGRESS" });
    if (activity.capabilities.can_edit) buttons.push({ label: "Mark done", status: "DONE" });
  } else if (activity.status === "IN_PROGRESS") {
    buttons.push({ label: "Mark done", status: "DONE" });
    buttons.push({ label: "Reset to upcoming", status: "UPCOMING" });
  } else if (activity.status === "DONE") {
    buttons.push({ label: "Reopen activity", status: "IN_PROGRESS" });
    if (activity.capabilities.can_edit) buttons.push({ label: "Reset to upcoming", status: "UPCOMING" });
  } else if (activity.status === "CANCELLED" && activity.capabilities.can_edit) {
    buttons.push({ label: "Restore activity", status: "UPCOMING" });
  }

  if (activity.capabilities.can_edit && activity.status !== "CANCELLED") {
    buttons.push({ label: "Cancel activity", status: "CANCELLED" });
  }
  return buttons;
}

function Status({ activity, onStatusChange }: Pick<Props, "activity" | "onStatusChange">) {
  const label = statuses[activity.status];
  const choices = activity.capabilities.can_update_status ? statusButtons(activity) : [];
  if (!onStatusChange || !choices.length) {
    return activity.status === "UPCOMING" ? null : <span className="text-sm text-muted-foreground">{label}</span>;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="Change status"
          aria-describedby={`stop-name-${activity.id} stop-status-${activity.id}`}
          className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-medium hover:bg-muted focus-visible:outline-2">
          <span id={`stop-status-${activity.id}`}>{label}</span><ChevronDown aria-hidden className="size-4 shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {choices.map((choice) => (
          <DropdownMenuItem key={choice.status} onSelect={() => onStatusChange(choice.status)} className="min-h-11">
            {choice.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function webLink(value: string | null) {
  return value && /^https?:\/\//i.test(value) ? value : null;
}

function Place({ activity }: { activity: TimelineActivity }) {
  const { destination, meeting, details } = activityPlaces(activity);
  const { location } = activity;
  const directions = location.location_mode === "STRUCTURED" ? webLink(location.open_url) : null;
  if (!destination && !meeting && !details.length) return null;

  return (
    <div className="grid min-w-0 content-start gap-1.5 text-muted-foreground">
      {destination && (
        <div className="flex min-w-0 items-baseline gap-2">
          <MapPin aria-hidden className="mt-1 size-4 shrink-0 self-start" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-1.5 leading-6">
              {meeting && <span className="shrink-0">Destination </span>}
              {directions ? (
                <a href={directions} target="_blank" rel="noreferrer"
                  className={cn(linkStyle, "-mt-2.5 py-2.5 underline decoration-foreground/30 hover:decoration-foreground")}
                  aria-label={`Open directions to ${destination}`}>
                  <span>{destination}</span><ArrowUpRight aria-hidden className="size-4 shrink-0" />
                </a>
              ) : <span className="font-medium text-foreground">{destination}</span>}
            </div>
            {details.map((line) => <p key={line} className="mt-0.5 text-[0.8125rem]">{line}</p>)}
          </div>
        </div>
      )}
      {!destination && details.map((line) => <p key={line}>Location note · {line}</p>)}
      {meeting && (
        <div className="flex min-w-0 items-start gap-2">
          <UsersRound aria-hidden className="mt-1 size-4 shrink-0" />
          <p className="leading-6"><span>Meet at</span> <span className="font-medium text-foreground">{meeting}</span></p>
        </div>
      )}
    </div>
  );
}

function reminderOffset(minutes: number) {
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function Extras({ activity }: { activity: TimelineActivity }) {
  const link = webLink(activity.external_link);
  const name = activity.contact_name.trim();
  const phone = activity.contact_phone.trim();
  const booking = activity.booking_reference.trim();
  // Keep the original formatting. Do not join multiple numbers or extensions.
  const dial = phone.replace(/[().\s-]/g, "");
  const callable = /^\+?\d{3,15}$/.test(dial);
  const reminders = activity.start_time ? activity.reminder_offsets_minutes : [];
  if (!name && !phone && !booking && !link && !reminders.length) return null;

  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-5 text-sm">
      {(name || phone) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2">
          <span className="inline-flex min-h-11 items-center gap-1.5 text-muted-foreground">
            <Phone aria-hidden className="size-4" />Contact
          </span>
          {name && <span className="min-w-0 font-medium">{name}</span>}
          {phone && (callable ? (
            <a className={cn(linkStyle, "tabular-nums underline decoration-foreground/35 hover:decoration-foreground")}
              href={`tel:${dial}`} aria-label={`Call ${name ? name + " " : ""}${phone}`}>{phone}</a>
          ) : <span className="min-w-0 select-text tabular-nums">{phone}</span>)}
        </div>
      )}
      {!!reminders.length && (
        <span className="inline-flex items-start gap-2 py-2.5 text-muted-foreground">
          <Bell className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span><span className="sr-only">Reminders: </span>{reminders.map(reminderOffset).join(", ")} before</span>
        </span>
      )}
      {link && (
        <a className={linkStyle} href={link} target="_blank" rel="noreferrer">
          Open link <ArrowUpRight aria-hidden className="size-4 shrink-0" />
        </a>
      )}
      {booking && (
        <Popover>
          <PopoverTrigger type="button" className="inline-flex min-h-11 items-center gap-1.5 rounded-sm font-medium underline-offset-4 hover:underline aria-expanded:underline">
            <Ticket aria-hidden className="size-4" />Booking details
          </PopoverTrigger>
          <PopoverContent align="start" collisionPadding={12} aria-label="Booking details"
            className="max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-24px)] overflow-auto rounded-xl text-sm motion-reduce:animate-none">
            <p className="text-muted-foreground">Booking reference</p>
            <p className="mt-1 font-medium select-text wrap-anywhere">{booking}</p>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

export function TimelineActivityNode({ activity, isCurrent, isHighlighted, actions, onStatusChange }: Props) {
  const { status, start_time: start, end_time: end } = activity;
  const closed = status === "CANCELLED" || status === "DONE";
  const assigned = activity.assignee_scope === "EVERYONE" ? "Everyone"
    : activity.assignee_scope === "USER" ? activity.assignee?.display_name : null;
  const current = isCurrent && !closed;
  const type = activity.activity_type?.label;

  return (
    <div data-current={current || undefined} data-highlighted={isHighlighted || undefined} data-status={status}
      className="grid min-w-0 text-sm wrap-anywhere @min-[12rem]/day:grid-cols-[4.25rem_minmax(0,1fr)] @lg/day:grid-cols-[5.5rem_minmax(0,1fr)]">
      <div className={cn("relative pt-5 pr-2 font-medium tabular-nums @min-[12rem]/day:border-r",
        current ? "text-signal" : closed && "text-muted-foreground")}>
        <span aria-hidden className={cn("absolute top-8 right-0 size-2 @max-[12rem]/day:hidden translate-x-1/2 -translate-y-1/2 rounded-full ring-[3px] ring-background",
          current ? "size-2.5 bg-current" : "bg-muted-foreground/60")} />
        {start ? (
          <div className="leading-6">
            <time dateTime={start} className="text-base font-semibold">{start.slice(0, 5)}</time>
            {end && <time dateTime={end} className="block text-[0.8125rem] text-muted-foreground">
              <span className="sr-only">Until </span>{end.slice(0, 5)}
            </time>}
          </div>
        ) : <span className="text-[0.8125rem] leading-6">{activity.time_mode === "ALL_DAY" ? "All day" : "Flexible"}</span>}
      </div>

      <div className={cn("min-w-0 rounded-lg pb-4 @min-[12rem]/day:ml-4 @min-[12rem]/day:py-4 @min-[12rem]/day:pr-1 @min-[12rem]/day:pl-2 @lg/day:ml-6 @lg/day:pl-3", isHighlighted && "bg-muted/80")}>
        <div className="flex flex-wrap items-start justify-between gap-x-4 @2xl/day:flex-nowrap">
          <div className="grid w-full min-w-0 gap-x-5 gap-y-2 pt-1 @3xl/day:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
            <div className="min-w-0">
              <h4 id={`stop-name-${activity.id}`} className={cn("text-base leading-6 font-semibold", closed && "text-muted-foreground", status === "CANCELLED" && "line-through")}>
                {activity.title}
              </h4>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-muted-foreground empty:hidden">
                {type && type !== activity.title && <span>{type}</span>}
                {assigned && (
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <UserRound aria-hidden className="size-3.5 shrink-0" />
                    <span><span className="sr-only">Assigned to </span><span>{assigned}</span></span>
                  </span>
                )}
              </div>
              {activity.note && <p className="mt-2 max-w-prose whitespace-pre-line">{activity.note}</p>}
            </div>
            <Place activity={activity} />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-1 empty:hidden @2xl/day:shrink-0">
            <Status activity={activity} onStatusChange={onStatusChange} />
            {actions}
          </div>
        </div>
        <Extras activity={activity} />
      </div>
    </div>
  );
}
