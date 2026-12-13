"use client";

import Link from "next/link";
import { ChevronRight, MapPin, UserRound, UsersRound } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { formatDateOnly } from "@/features/trips/domain/date-only";
import type { TimelineActivity, TimelineResponse } from "@/features/trips/domain/types";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { useRulerChoice } from "./overview-day-ruler-state";
import { nextOverviewActivity } from "./overview-next-activity";
import { buildActivityHref } from "./timeline-url-state";
import { activityPlaces, getActiveActivityIds, groupActivitiesForDay, localDateParts } from "./timeline-view-model";
import { activityTime } from "./trip-today-model";
import styles from "./overview-day-ruler.module.css";

type Props = { data: TimelineResponse; now: Date; href: string };
type Stop = { item: TimelineActivity; minute: number };
type Mark = { minute: number; stops: Stop[] };
const dayMinutes = 24 * 60;
const percent = (minute: number) => `${minute / dayMinutes * 100}%`;
const dayLabel = (date: string) => formatDateOnly(date, { weekday: "short", month: "short", day: "numeric" });

// Work outwards from the selected stop so its position is always exact.
// Neighbours inside the same touch target share a picker, never an invisible hit area.
function layoutMarks(stops: Stop[], selected: number, width: number) {
  const pivot = Math.max(0, selected);
  const marks: Mark[] = [];
  function add(stop: Stop, before: boolean) {
    const previous = before ? marks[0] : marks.at(-1);
    if (previous && Math.abs(previous.minute - stop.minute) * width < 44 * dayMinutes) {
      if (before) previous.stops.unshift(stop);
      else previous.stops.push(stop);
    } else {
      const mark = { minute: stop.minute, stops: [stop] };
      if (before) marks.unshift(mark);
      else marks.push(mark);
    }
  }
  for (let i = pivot; i < stops.length; i++) add(stops[i], false);
  for (let i = pivot - 1; i >= 0; i--) add(stops[i], true);
  return marks;
}

const ticks = Array.from({ length: 97 }, (_, i) => {
  const height = i % 24 === 0 ? 11 : i % 4 === 0 ? 7 : 3;
  const x = percent(i * 15);
  return <line key={i} x1={x} x2={x} y1={32 - height} y2={32 + height} opacity={height === 3 ? 0.25 : 0.55} />;
});

export function OverviewDayRuler({ data, now, href }: Props) {
  const local = localDateParts(data.trip_timezone, now);
  const next = nextOverviewActivity(data.sections, data.trip_timezone, now);
  const scope = JSON.stringify([href, data.trip_timezone, local.date, next?.day, next?.activity.id]);
  const { selectedId, choose } = useRulerChoice(scope);
  const { date, minutes, displayTime } = local;
  const today = data.sections.find((day) => day.section_date === date && day.is_in_trip_range);
  const { timeline } = groupActivitiesForDay(today?.activities ?? []);
  const stops: Stop[] = [];
  for (const item of timeline) {
    if (!item.start_time || item.status === "CANCELLED") continue;
    const [hour, minute] = item.start_time.split(":").map(Number);
    stops.push({ item, minute: hour * 60 + minute });
  }

  const [open, setOpen] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const readout = useRef<HTMLDivElement>(null);
  const focusSelection = useRef(false);
  const removedFocus = useRef(false);
  // A clock tick can regroup two buttons into one. Leave an existing focus
  // alone and only replace a focused control that actually left the DOM.
  const watchFocus = useCallback((control: HTMLButtonElement | null) => {
    if (!control) return;
    return () => {
      if (document.activeElement === control) removedFocus.current = true;
    };
  }, []);
  const picked = stops.find(({ item }) => item.id === selectedId)?.item;
  const activity = picked ?? next?.activity;
  const day = picked ? date : next?.day;
  const selected = day === date ? stops.findIndex(({ item }) => item === activity) : -1;
  const marks = layoutMarks(stops, selected, width);
  const isNext = activity === next?.activity;
  const active = getActiveActivityIds(timeline, minutes);

  useLayoutEffect(() => {
    const element = track.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const lost = removedFocus.current && document.activeElement === document.body;
    removedFocus.current = false;
    if (!focusSelection.current && !lost) return;
    focusSelection.current = false;
    const target = track.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    (target ?? readout.current)?.focus({ preventScroll: true });
  });

  function select(item: TimelineActivity | null) {
    focusSelection.current = open !== null || item !== activity;
    setOpen(null);
    choose(item && item !== next?.activity ? item.id : null);
  }

  function move(event: KeyboardEvent, index: number) {
    const destination = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1
      : event.key === "Home" ? 0 : event.key === "End" ? stops.length - 1 : null;
    if (destination === null || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (stops[destination]) select(stops[destination].item);
  }

  function markButton({ minute, stops: group }: Mark) {
    const pressed = selected >= 0 && group.includes(stops[selected]);
    const stop = pressed ? stops[selected] : group[0];
    const label = `${activityTime(stop.item)} ${stop.item.title}`;
    const multiple = group.length > 1;
    const button = (
      <button key={minute} id={`ruler-stop-${minute}`} ref={watchFocus} type="button" className={styles.dot} style={{ left: percent(minute) }}
        aria-pressed={pressed} aria-label={multiple ? `${group.length} stops including ${label}` : label}
        onKeyDown={(event) => move(event, stops.indexOf(stop))}
        onClick={multiple ? undefined : () => select(stop.item)}>
        <span aria-hidden="true">{multiple ? group.length : null}</span>
      </button>
    );
    if (!multiple) return button;
    const picker = JSON.stringify([date, minute, ...group.map(({ item }) => item.id)]);
    return (
      <Popover key={minute} open={open === picker} onOpenChange={(value) => setOpen(value ? picker : null)}>
        <PopoverTrigger asChild>{button}</PopoverTrigger>
        <PopoverContent aria-label="Choose a stop" collisionPadding={12}
          className="max-h-[min(60dvh,var(--radix-popover-content-available-height))] w-80 max-w-[calc(100vw-24px)] overflow-y-auto p-1 motion-reduce:animate-none"
          onCloseAutoFocus={(event) => { if (track.current?.contains(document.activeElement)) event.preventDefault(); }}>
          {group.map(({ item }) => (
            <button type="button" ref={watchFocus} key={item.id} aria-pressed={item === activity}
              className="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-sm px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline-2 aria-pressed:bg-muted aria-pressed:font-semibold"
              onClick={() => select(item)}>
              <span className="shrink-0 tabular-nums">{activityTime(item)}</span>
              <span className="wrap-anywhere">{item.title}</span>
            </button>
          ))}
        </PopoverContent>
      </Popover>
    );
  }

  const state = isNext ? (next?.current ? "Now" : "")
    : activity?.status === "DONE" ? "Completed"
    : activity?.status === "IN_PROGRESS" || (activity && active.has(activity.id)) || activity?.start_time?.slice(0, 5) === displayTime
      ? "Now" : stops[selected]?.minute < minutes ? "Earlier" : "Later";

  return (
    <section aria-label="Trip schedule" className={styles.schedule}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <time className="text-[1.375rem] leading-snug font-semibold tracking-tight" dateTime={date}>{dayLabel(date)}</time>
        <Link id={`overview-stop-${activity?.id ?? "timeline"}`} className={`${styles.action} text-sm font-medium`} href={activity ? buildActivityHref(href, "", activity.id) : href} prefetch={false}>
          Open Timeline <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
        </Link>
      </div>
      <div ref={track} role="group" aria-label="Choose a stop in local time" className={styles.track}>
        <svg aria-hidden="true" width="100%" height="48" stroke="currentColor">
          {ticks}
          <line x1={percent(minutes)} x2={percent(minutes)} y1="9" y2="45" stroke="var(--ruler-accent)" strokeWidth="1.5" />
        </svg>
        <span className={styles.now} style={{ left: `clamp(3em - 22px, ${percent(minutes)}, 100% - 3em + 22px)` }}>Now {displayTime}</span>
        {[0, 6, 12, 18, 24].map((hour) => (
          <span aria-hidden="true" className={styles.hour} key={hour} style={{ left: percent(hour * 60) }}>
            {String(hour).padStart(2, "0")}
          </span>
        ))}
        {marks.map(markButton)}
        {selected >= 0 && <span aria-hidden="true" className={styles.pointer} style={{ left: percent(stops[selected].minute) }} />}
      </div>
      <div ref={readout} tabIndex={-1} aria-live="polite" aria-atomic="true" className="rounded-sm focus-visible:outline-2">
        {activity && day ? (
          <Meeting activity={activity} day={day} label={day === date ? state : dayLabel(day)} />
        ) : <h2 className="mt-6 text-xl font-semibold">No upcoming activities</h2>}
      </div>
      {next && !isNext && (
        <button ref={watchFocus} type="button" className={`${styles.action} mt-2 text-sm font-medium`} onClick={() => select(null)}>
          {next.current ? "Return to current stop" : "Return to next stop"} · {activityTime(next.activity)}
        </button>
      )}
    </section>
  );
}

function Meeting({ activity, day, label }: { activity: TimelineActivity; day: string; label: string }) {
  const { assignee, start_time: start, end_time: end } = activity;
  const { destination, meeting } = activityPlaces(activity);
  const owner = activity.assignee_scope === "EVERYONE" ? "Everyone"
    : activity.assignee_scope === "USER" && assignee ? assignee.display_name : null;

  return (
    <div className={styles.meeting}>
      <div>
        {label && <p className="text-sm font-medium text-muted-foreground">{label}</p>}
        {start ? (
          <time className={styles.time} dateTime={`${day}T${start}`}>{start.slice(0, 5)}</time>
        ) : <p className="text-2xl font-medium">{activityTime(activity)}</p>}
        {end && <p className="text-sm text-muted-foreground">Until {end.slice(0, 5)}</p>}
      </div>
      <div className="min-w-0">
        <h2>{activity.title}</h2>
        <div className={styles.details}>
          {destination && <span><MapPin aria-hidden /><span>{meeting && "Destination "}<span>{destination}</span></span></span>}
          {meeting && <span><UsersRound aria-hidden /><span>Meet at <span>{meeting}</span></span></span>}
          {owner && <span><UserRound aria-hidden="true" /><span>Assigned to {owner}</span></span>}
        </div>
      </div>
    </div>
  );
}
