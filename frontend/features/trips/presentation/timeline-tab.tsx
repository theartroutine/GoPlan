"use client";

import Link from "next/link";
import { memo, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";

import { formatDateOnly } from "@/features/trips/domain/date-only";
import type { TimelineSection } from "@/features/trips/domain/types";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { OfflineItinerary } from "./offline-itinerary";
import { TimelineDay } from "./timeline-day";
import { TimelineDialogs } from "./timeline-dialogs";
import { useTimelineNow } from "./timeline-now";
import { formatSectionDate } from "./timeline-view-model";
import { useTripContext } from "./trip-context";
import { TripTabRefreshError, useTimelineData } from "./trip-tab-data";
import { useTimelineActions } from "./use-timeline-actions";
import { useTimelineNavigation, type TimelineLinks } from "./use-timeline-navigation";

const DayStrip = memo(function DayStrip({ days, selected, links }: {
  days: TimelineSection[];
  selected: TimelineSection | null;
  links: TimelineLinks;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    function measure() {
      if (!el) return;
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges((old) => old.left === left && old.right === right ? old : { left, right });
    }
    function resize() {
      if (!el) return;
      const current = el.querySelector<HTMLElement>('[aria-current="page"]');
      if (current) {
        const delta = current.getBoundingClientRect().left - el.getBoundingClientRect().left;
        if (delta < 0 || delta + current.offsetWidth > el.clientWidth) el.scrollLeft += delta;
      }
      measure();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    el.addEventListener("scroll", measure);
    resize();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [selected?.id, days]);

  function scroll(direction: number) {
    const el = strip.current;
    if (el) el.scrollBy({ left: direction * Math.max(100, el.clientWidth * 0.8) });
  }

  const tab = "inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-foreground/25 bg-card px-3 text-sm font-medium hover:border-foreground/60 hover:bg-muted active:bg-foreground/10 focus-visible:-outline-offset-4 aria-[current=page]:border-foreground aria-[current=page]:bg-foreground aria-[current=page]:text-background aria-[current=page]:focus-visible:outline-background motion-safe:transition-colors";
  const arrow = "hidden size-11 shrink-0 place-items-center rounded-lg hover:bg-muted aria-disabled:opacity-35 @md/schedule:grid";
  return (
    <nav aria-label="Schedule days" className="sticky top-0 z-10 flex min-w-0 items-center gap-2 bg-background py-2">
      <Link href={links.overview()} aria-current={!selected ? "page" : undefined}
        prefetch={false} scroll={false} className={tab}>All days</Link>
      {(edges.left || edges.right) && (
        <button type="button" className={arrow} aria-disabled={!edges.left} aria-label="Earlier dates" onClick={() => edges.left && scroll(-1)}>
          <ChevronLeft aria-hidden className="size-4" />
        </button>
      )}
      <div ref={strip} className="flex min-w-0 gap-2 overflow-x-auto overscroll-x-contain [scrollbar-width:none] motion-safe:scroll-smooth">
        {days.map((day) => (
          <Link key={day.id} href={links.day(day.id)} id={`agenda-day-${day.id}`}
            aria-current={selected?.id === day.id ? "page" : undefined}
            aria-label={`Open day: ${day.label}, ${formatSectionDate(day.section_date)}`}
            title={day.label} scroll={false} prefetch={false} className={tab}>
            <time dateTime={day.section_date}>{formatDateOnly(day.section_date, { weekday: "short", day: "numeric", month: "short" })}</time>
          </Link>
        ))}
      </div>
      {(edges.left || edges.right) && (
        <button type="button" className={arrow} aria-disabled={!edges.right} aria-label="Later dates" onClick={() => edges.right && scroll(1)}>
          <ChevronRight aria-hidden className="size-4" />
        </button>
      )}
    </nav>
  );
});

export function TimelineTab() {
  const timeline = useTimelineData();
  return <TimelineContent timeline={timeline} />;
}

function TimelineContent({ timeline }: { timeline: ReturnType<typeof useTimelineData> }) {
  const { tripId, data: detail } = useTripContext();
  const terminal = detail?.trip.status === "COMPLETED" || detail?.trip.status === "CANCELLED";
  const { data, loading, preview, error, reload } = timeline;
  const now = useTimelineNow(data?.trip_timezone ?? "UTC");
  const { selectedSection, targetActivityId, links } = useTimelineNavigation(tripId, timeline, now.date);
  const { editor, updateStatus, actionError, dialogs, hasDraft, discardDraft } = useTimelineActions(tripId, timeline);

  if (!data && loading) return (
    <div data-testid="timeline-skeleton" role="status" aria-label="Loading timeline" className="mx-auto max-w-[1104px] space-y-6 p-6 motion-safe:animate-pulse">
      <div className="h-7 w-36 rounded-md bg-muted" />
      <div className="h-36 rounded-xl bg-muted" />
    </div>
  );

  const failed = !!error && (!data || !hasDraft);
  const days = selectedSection ? [selectedSection] : data?.sections ?? [];
  return (
    <TooltipProvider delayDuration={0}>
      <div className="@container/schedule mx-auto w-full max-w-[1064px] px-4 pt-3 pb-10 sm:px-6 lg:px-8 @rail/trip:pt-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h1 className="trip-page-title">Timeline</h1>
          <div className="flex flex-wrap items-center gap-2">
            {detail && !terminal && <OfflineItinerary tripId={tripId} blocked={!data || preview || loading || !!error} />}
            {editor && data?.permissions.can_create_sections && (
              <Button type="button" className="min-h-11 rounded-lg px-3 shadow-none"
                onClick={() => editor.openSectionModal({ kind: "create" })}>
                <Plus aria-hidden /> Add day
              </Button>
            )}
          </div>
        </div>
        {preview && <p role="status" className="my-3 text-sm text-muted-foreground">Checking for timeline updates...</p>}
        {actionError && !hasDraft && <p role="alert" className="my-3 text-sm text-destructive">{actionError}</p>}
        {failed ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-destructive">{error}</p>
            <Button variant="outline" className="min-h-11" disabled={loading} onClick={() => void reload()}>Try again</Button>
          </div>
        ) : data && (
          !days.length ? (
            <h2 className="mt-5 rounded-xl bg-muted px-5 py-8 text-base font-medium">
              {editor ? "Start building your timeline" : "Timeline is not ready yet"}
            </h2>
          ) : (
            <>
              <DayStrip days={data.sections} selected={selectedSection} links={links} />
              <div className={cn("mt-4 space-y-10", !selectedSection && "pb-4")}>
                {days.map((day) => (
                  <TimelineDay key={day.id} section={day} timeZone={data.trip_timezone}
                    now={day.section_date === now.date ? now : null}
                    showYear={day.section_date.slice(0, 4) !== now.date.slice(0, 4)}
                    targetActivityId={targetActivityId} editor={editor} onUpdateStatus={updateStatus} />
                ))}
              </div>
            </>
          )
        )}
        {error && !failed && <TripTabRefreshError error={error} loading={loading} retry={reload} discard={discardDraft} />}
        {data && <TimelineDialogs data={data} dialogs={dialogs} />}
      </div>
    </TooltipProvider>
  );
}
