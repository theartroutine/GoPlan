"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";

import { formatDateOnly, getInclusiveDateOnlySpan } from "@/features/trips/domain/date-only";
import type { TimelineSection } from "@/features/trips/domain/types";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { buildDayHref } from "./timeline-url-state";
import { useTripContext } from "./trip-context";
import { TripTabRefreshError, type useTimelineData } from "./trip-tab-data";
import type { TimelineActions } from "./use-timeline-actions";

const TimelineDialogs = dynamic(() => import("./timeline-dialogs").then((module) => module.TimelineDialogs), {
  loading: () => <p role="status">Opening form…</p>,
});

const PAGE_SIZE = 6;
const titleClass = "text-[1.75rem] leading-[1.3] font-semibold tracking-tight text-balance sm:text-[2.75rem]";

function openDayTitle(date: string) {
  return `${formatDateOnly(date, { weekday: "long", month: "short", day: "numeric" })} is open`;
}

// Calendar offsets stay independent of the viewer's time zone and DST.
function dateAt(start: string, offset: number) {
  const date = new Date(start);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function coverage(start: string, end: string, sections: TimelineSection[]) {
  const total = getInclusiveDateOnlySpan(start, end);
  const days = new Map<number, { id: string; stops: number }>();
  let planned = 0;
  for (const section of sections) {
    const date = section.section_date;
    if (!date || !section.is_in_trip_range || date < start || date > end) continue;
    const stops = section.activities.filter((activity) => activity.status !== "CANCELLED").length;
    days.set(getInclusiveDateOnlySpan(start, date) - 1, { id: section.id, stops });
    if (stops) planned++;
  }
  // A trip can span years with only a handful of timeline sections.
  let gap = 0;
  while (days.get(gap)?.stops) gap++;
  return { days, total, planned, gap: gap < total ? gap : null };
}

function PlanningDays({ start, timeline, plan, onAdd, page, setPage }: {
  onAdd?: (date: string) => void;
  page: number;
  setPage: (page: number) => void;
  start: string;
  timeline: string;
  plan: ReturnType<typeof coverage>;
}) {
  const { days, total, planned, gap } = plan;
  const first = page * PAGE_SIZE;
  const last = Math.min(first + PAGE_SIZE, total);
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 text-sm text-muted-foreground">
        <p>{planned} of {total} {total === 1 ? "day" : "days"} planned</p>
        {total > PAGE_SIZE && (
          <div className="flex items-center gap-1">
            <Button id="plan-previous" variant="ghost" size="icon" className="size-11" aria-label="Previous dates"
              disabled={!first} onClick={() => setPage(page - 1)}><ChevronLeft /></Button>
            <span aria-live="polite">Days {first + 1}–{last}</span>
            <Button id="plan-next" variant="ghost" size="icon" className="size-11" aria-label="Next dates"
              disabled={last === total} onClick={() => setPage(page + 1)}><ChevronRight /></Button>
          </div>
        )}
      </div>
      <ol aria-label="Daily itinerary" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))] gap-2">
        {Array.from({ length: last - first }, (_, index) => {
          const offset = first + index;
          const date = dateAt(start, offset);
          const day = days.get(offset);
          const label = (
            <>
              <time dateTime={date} className="block font-semibold">
                {formatDateOnly(date, { weekday: "short", month: "short", day: "numeric" })}
              </time>
              <span className="mt-1 flex items-center gap-1 text-[0.8125rem] text-muted-foreground">
                {day?.stops ? `${day.stops} ${day.stops === 1 ? "stop" : "stops"}` : "Free day"}
                {day ? <ChevronRight aria-hidden className="size-3.5" />
                  : onAdd && <Plus aria-hidden className="size-3.5" />}
              </span>
            </>
          );
          return (
            <li key={date} className={cn("border-t-2 text-sm",
              day?.stops ? "border-foreground" : "border-border",
              offset === gap && (day || onAdd) && "border-current text-signal")}>
              {day ? (
                <Link id={`plan-day-${date}`} href={buildDayHref(timeline, "", day.id)} prefetch={false}
                  className="block py-3 hover:bg-muted active:bg-muted focus-visible:-outline-offset-2">
                  {label}
                </Link>
              ) : onAdd ? (
                <button type="button" id={`plan-day-${date}`} onClick={() => onAdd(date)}
                  aria-label={`Plan ${formatDateOnly(date, { month: "long", day: "numeric", year: "numeric" })}`}
                  className="block w-full py-3 text-left hover:bg-muted active:bg-muted focus-visible:-outline-offset-2">
                  {label}
                </button>
              ) : <div className="py-3">{label}</div>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function OverviewPlanning({ tripId, canEdit, read, actions }: {
  tripId: string;
  canEdit: boolean;
  read: ReturnType<typeof useTimelineData>;
  actions: TimelineActions;
}) {
  const { data: detail } = useTripContext();
  const [view, setView] = useState<{ start: string; page: number } | null>(null);
  const { data, preview, loading, error, reload } = read;
  const { editor, dialogs, hasDraft, discardDraft } = actions;
  const timeline = `/trips/${tripId}/timeline`;
  if (!detail) return null;
  const { start_date: start, end_date: end } = detail.trip;
  // Keep an open form mounted across refreshes, just as Timeline does.
  if (preview || (loading && (!data || !hasDraft))) {
    // On phones the plan precedes About. Reserve one row of days and the actions,
    // and let the first day's title wrap at the actual width before the read finishes.
    return (
      <>
        <p role="status" className="text-muted-foreground">Checking the itinerary…</p>
        {(!data || preview) && (
          <div
            aria-hidden="true"
            data-title={openDayTitle(start)}
            className={cn(titleClass, "invisible pb-38 before:content-[attr(data-title)] sm:pb-41 @rail/trip:hidden")}
          />
        )}
      </>
    );
  }
  if (!data || (error && !hasDraft)) return (
    <div className="flex flex-wrap items-center gap-3">
      <p role="alert">Couldn’t load the itinerary.</p>
      <Button variant="outline" className="min-h-11" onClick={() => void reload()}>Try again</Button>
    </div>
  );

  const plan = coverage(start, end, data.sections);
  const openDate = plan.gap === null ? null : dateAt(start, plan.gap);
  const openDay = plan.gap === null ? null : plan.days.get(plan.gap);
  const href = canEdit && editor && openDay ? buildDayHref(timeline, "", openDay.id) : timeline;
  const canAdd = canEdit && editor && openDate && (openDay || data.permissions.can_create_sections);
  const title = openDate
    ? openDayTitle(openDate)
    : plan.total === 1 ? "Your day is planned" : "Every day has a plan";

  return (
    <section aria-label="Itinerary" className="min-w-0 space-y-5 sm:space-y-8">
      <PlanningDays start={start} plan={plan} timeline={timeline}
        page={view?.start === start ? Math.min(view.page, Math.ceil(plan.total / PAGE_SIZE) - 1)
          : Math.floor((plan.gap ?? 0) / PAGE_SIZE)}
        setPage={(page) => setView({ start, page })}
        onAdd={canEdit && editor && data.permissions.can_create_sections
          ? (date) => editor.openSectionModal({ kind: "create", initialDate: date }) : undefined}
      />
      <div>
        <h2 className={titleClass}>{title}</h2>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {canAdd && (
            <Button id="plan-add" type="button" className="min-h-11 rounded-lg shadow-none" onClick={() => {
              if (openDay) editor.openActivityModal({ kind: "create", sectionId: openDay.id, sectionDate: openDate });
              else editor.openSectionModal({ kind: "create", initialDate: openDate });
            }}>
              <Plus aria-hidden /> {openDay ? "Add activity" : "Add day"}
            </Button>
          )}
          <Button asChild variant={canAdd ? "ghost" : "default"} className="min-h-11 rounded-lg shadow-none">
            <Link id="plan-timeline" href={href} prefetch={false}>Open Timeline <ChevronRight aria-hidden /></Link>
          </Button>
        </div>
      </div>
      {canEdit && hasDraft && <TimelineDialogs data={data} dialogs={dialogs} />}
      {error && <TripTabRefreshError error={error} loading={loading} retry={reload} discard={discardDraft} />}
    </section>
  );
}
