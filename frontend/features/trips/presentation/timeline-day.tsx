import { Pencil, Plus, Trash2 } from "lucide-react";
import { Fragment } from "react";

import { formatDateOnly } from "@/features/trips/domain/date-only";
import type { TimelineActivity, TimelineResponse, TimelineSection } from "@/features/trips/domain/types";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { TimelineActivityNode } from "./timeline-activity-node";
import { NowDivider, type TimelineNow } from "./timeline-now";
import {
  canDeleteDay,
  getActiveActivityIds,
  getNowMarkerPlacement,
  groupActivitiesForDay,
  type NowMarkerPlacement,
} from "./timeline-view-model";
import type { TimelineEditor } from "./use-timeline-actions";
import {
  timelineActivityElementId,
  TIMELINE_NOW_MARKER_ELEMENT_ID,
} from "./use-timeline-navigation";

const targetStyle = "scroll-my-24 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2";

function DayHeading({ section, editor, date, isToday }: {
  section: TimelineSection;
  editor: TimelineEditor | null;
  date: string;
  isToday: boolean;
}) {
  const name = section.label;

  return (
    <header className="mb-2 flex min-h-12 flex-wrap items-center gap-x-6 gap-y-1">
      <div className="flex min-w-0 flex-1 basis-full flex-wrap items-center justify-between gap-x-4 gap-y-1 @xl/day:basis-72">
        <div className="flex min-w-0 items-center">
          <h2 id={`timeline-day-detail-${section.id}`} tabIndex={-1}
            className="min-w-0 scroll-mt-24 text-xl leading-snug font-semibold tracking-tight wrap-anywhere">
            {name}
          </h2>
          {editor && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" aria-label={`Edit ${name}`} aria-haspopup="dialog"
                  className="group grid size-11 shrink-0 cursor-pointer place-items-center rounded-lg focus-visible:outline-2"
                  onClick={() => editor.openSectionModal({ kind: "edit", section })}>
                  <span className="grid size-8 place-items-center rounded-lg bg-muted group-hover:bg-foreground/15 motion-safe:transition-colors">
                    <Pencil aria-hidden className="size-4" />
                  </span>
                </button>
              </TooltipTrigger>
              <TooltipContent>Edit day</TooltipContent>
            </Tooltip>
          )}
          {isToday && <span className={cn("shrink-0 text-sm font-medium text-[#b43c1e] dark:text-[#ff9778]", !editor && "ml-3")}>Today</span>}
        </div>
        <div className="ml-auto flex flex-wrap justify-end gap-x-2 text-sm text-muted-foreground">
          {!section.is_in_trip_range && <span>Outside trip dates</span>}
          <time dateTime={section.section_date}>{date}</time>
        </div>
      </div>
      {editor && (
        <div className="ml-auto flex items-center gap-1">
          {canDeleteDay(section) && (
            <Button type="button" variant="ghost" size="icon" className="size-11 text-muted-foreground hover:text-destructive"
              aria-label={`Delete ${name}`} onClick={() => editor.setDeleteDialog({ kind: "section", section })}>
              <Trash2 aria-hidden />
            </Button>
          )}
          <Button type="button" variant="ghost" aria-label={`Add activity to ${name}`}
            className="min-h-11 rounded-lg px-2 font-medium"
            onClick={() => editor.openActivityModal({ kind: "create", sectionId: section.id })}>
            <Plus aria-hidden />Add activity
          </Button>
        </div>
      )}
    </header>
  );
}

function NowMarkerItem({ displayTime }: { displayTime: string }) {
  return (
    <li id={TIMELINE_NOW_MARKER_ELEMENT_ID} tabIndex={-1} className={targetStyle}>
      <NowDivider displayTime={displayTime} />
    </li>
  );
}

function EditActions({ title, edit, remove }: {
  title: string;
  edit?: () => void;
  remove?: () => void;
}) {
  const actions = [
    { label: `Edit ${title}`, run: edit, Icon: Pencil },
    { label: `Delete ${title}`, run: remove, Icon: Trash2 },
  ];
  return (
    <div className="inline-flex items-center" role="group" aria-label={`Actions for ${title}`}>
      {actions.map(({ label, run, Icon }) => run && (
        <Tooltip key={label}>
          <TooltipTrigger asChild>
            <Button type="button" size="icon" variant="ghost" aria-label={label} onClick={run}
              className={cn("size-[44px] text-muted-foreground", Icon === Trash2 && "hover:text-destructive")}>
              <Icon aria-hidden className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent className="max-w-xs wrap-anywhere">{label}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

export function TimelineDay({
  data, section, now, targetActivityId, editor, onUpdateStatus,
}: {
  data: TimelineResponse;
  section: TimelineSection;
  now: TimelineNow;
  targetActivityId: string | null;
  editor: TimelineEditor | null;
  onUpdateStatus?: (activity: TimelineActivity, status: TimelineActivity["status"]) => void;
}) {
  const groups = groupActivitiesForDay(section.activities);
  const isToday = section.section_date === now.date;
  const placement: NowMarkerPlacement = isToday
    ? getNowMarkerPlacement(groups.timeline, data.trip_timezone, now.instant)
    : { kind: "none" };
  const activeIds = isToday ? getActiveActivityIds(groups.timeline, now.minutes) : null;
  const date = formatDateOnly(section.section_date, {
    weekday: "short", month: "short", day: "numeric",
    year: section.section_date.slice(0, 4) === now.date.slice(0, 4) ? undefined : "numeric",
  });

  function renderActions(activity: TimelineActivity) {
    const { can_edit, can_delete } = activity.capabilities;
    if (!editor || (!can_edit && !can_delete)) return null;
    return (
      <EditActions title={activity.title}
        edit={can_edit ? () => editor.openActivityModal({ kind: "edit", activity }) : undefined}
        remove={can_delete ? () => editor.setDeleteDialog({ kind: "activity", activity }) : undefined}
      />
    );
  }

  function renderGroup(label: string, activities: TimelineActivity[]) {
    if (!activities.length) return null;
    return (
      <>
        <h3 className="sr-only">{label}</h3>
        <ol aria-label={label}>
          {activities.map((activity) => {
            const before = (placement.kind === "before" || placement.kind === "inside") && placement.activityId === activity.id;
            const after = (placement.kind === "between" && placement.previousActivityId === activity.id)
              || (placement.kind === "after" && placement.activityId === activity.id);
            return (
              <Fragment key={activity.id}>
                {before && <NowMarkerItem displayTime={now.displayTime} />}
                <li id={timelineActivityElementId(activity.id)} tabIndex={-1} className={targetStyle}>
                  <TimelineActivityNode
                    activity={activity}
                    actions={renderActions(activity)}
                    isCurrent={isToday && (activity.status === "IN_PROGRESS" || activeIds?.has(activity.id)
                      || activity.start_time?.slice(0, 5) === now.displayTime)}
                    isHighlighted={targetActivityId === activity.id}
                    onStatusChange={onUpdateStatus ? (status) => onUpdateStatus(activity, status) : undefined}
                  />
                </li>
                {after && <NowMarkerItem displayTime={now.displayTime} />}
              </Fragment>
            );
          })}
        </ol>
      </>
    );
  }

  return (
    <section aria-label={section.label} className="@container/day min-w-0">
      <DayHeading section={section} editor={editor} date={date} isToday={isToday} />

      {renderGroup("All-day", groups.allDay)}
      {isToday && placement.kind === "none" && (
        <div id={TIMELINE_NOW_MARKER_ELEMENT_ID} tabIndex={-1} className={targetStyle}>
          <NowDivider displayTime={now.displayTime} />
        </div>
      )}
      {renderGroup("Scheduled", groups.timeline)}
      {renderGroup("Flexible", groups.flexible)}
      {section.activities.length === 0 && (
        <p className="rounded-lg bg-muted/60 px-4 py-4 text-sm text-muted-foreground">No activities yet.</p>
      )}
    </section>
  );
}
