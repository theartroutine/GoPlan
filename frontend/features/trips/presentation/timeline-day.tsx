import { ArrowLeft, CalendarDays, Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";

import type { TimelineActivity, TimelineResponse, TimelineSection } from "@/features/trips/domain/types";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { TimelineActivityNode } from "@/features/trips/presentation/timeline-activity-node";
import { NowDivider, type TimelineNow } from "@/features/trips/presentation/timeline-now";
import {
  canDeleteDay,
  getActiveActivityIds,
  getNowMarkerPlacement,
  groupActivitiesForDay,
  sectionPositionLabel,
  type NowMarkerPlacement,
  type SectionDatePosition,
} from "@/features/trips/presentation/timeline-view-model";
import type { TimelineEditor } from "@/features/trips/presentation/use-timeline-actions";
import {
  timelineActivityElementId,
  TIMELINE_NOW_MARKER_ELEMENT_ID,
  type TimelineLinks,
} from "@/features/trips/presentation/use-timeline-navigation";

const EMPTY_ACTIVE_IDS: ReadonlySet<string> = new Set();

function datePositionTone(position: SectionDatePosition): string {
  if (position === "Today") {
    return "bg-primary text-primary-foreground";
  }
  if (position === "Upcoming") {
    return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300";
  }
  return "bg-muted text-muted-foreground";
}

function SectionDateBadge({
  sectionDate,
  datePosition,
}: {
  sectionDate: string;
  datePosition: SectionDatePosition;
}) {
  return (
    <span className="inline-flex min-w-fit flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <CalendarDays aria-hidden="true" className="size-3.5" />
        <span className="tabular-nums font-medium text-foreground">{sectionDate}</span>
      </span>
      <span
        className={cn(
          "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase leading-none",
          datePositionTone(datePosition),
        )}
      >
        {datePosition}
      </span>
    </span>
  );
}

function isNowMarkerBefore(activity: TimelineActivity, placement: NowMarkerPlacement): boolean {
  return (
    (placement.kind === "before" && placement.activityId === activity.id) ||
    (placement.kind === "inside" && placement.activityId === activity.id)
  );
}

function isNowMarkerAfter(activity: TimelineActivity, placement: NowMarkerPlacement): boolean {
  return (
    (placement.kind === "between" && placement.previousActivityId === activity.id) ||
    (placement.kind === "after" && placement.activityId === activity.id)
  );
}

function NowMarkerItem({ displayTime }: { displayTime: string }) {
  return (
    <li id={TIMELINE_NOW_MARKER_ELEMENT_ID} className="scroll-mt-24">
      <NowDivider displayTime={displayTime} />
    </li>
  );
}

function IconButton({
  label,
  children,
  onClick,
  variant = "outline",
  className,
}: {
  label: string;
  children: React.ReactNode;
  onClick: () => void;
  variant?: "outline" | "destructive" | "ghost";
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant={variant}
          aria-label={label}
          onClick={onClick}
          className={className}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function TimelineDay({
  data, section, now, links, targetActivityId, editor, onUpdateStatus,
}: {
  data: TimelineResponse;
  section: TimelineSection;
  now: TimelineNow;
  links: TimelineLinks;
  targetActivityId: string | null;
  editor: TimelineEditor | null;
  onUpdateStatus?: (activity: TimelineActivity, status: TimelineActivity["status"]) => void;
}) {
  function renderActivityActions(activity: TimelineActivity) {
    if (!editor || (!activity.capabilities.can_edit && !activity.capabilities.can_delete)) {
      return null;
    }

    return (
      <div
        className="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-background/80 p-0.5 shadow-xs"
        role="group"
        aria-label={`Actions for ${activity.title}`}
      >
        {activity.capabilities.can_edit && (
          <IconButton
            label={`Edit ${activity.title}`}
            variant="ghost"
            className="size-7 text-muted-foreground hover:text-foreground"
            onClick={() => editor.openActivityModal({ kind: "edit", activity })}
          >
            <Pencil className="size-3.5" />
          </IconButton>
        )}
        {activity.capabilities.can_delete && (
          <IconButton
            label={`Delete ${activity.title}`}
            variant="ghost"
            className="size-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:ring-destructive/20"
            onClick={() => editor.setDeleteDialog({ kind: "activity", activity })}
          >
            <Trash2 className="size-3.5" />
          </IconButton>
        )}
      </div>
    );
  }

  function renderActivityGroup(
    label: string,
    activities: TimelineActivity[],
    nowMarkerPlacement: NowMarkerPlacement = { kind: "none" },
    activeIds: ReadonlySet<string> = EMPTY_ACTIVE_IDS,
    displayTime = "",
  ) {
    if (activities.length === 0) return null;

    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <h4 className="text-xs font-semibold uppercase text-muted-foreground">{label}</h4>
          <span className="text-[11px] text-muted-foreground">{activities.length}</span>
        </div>
        <ol className="space-y-2">
          {activities.map((activity) => (
            <Fragment key={activity.id}>
              {isNowMarkerBefore(activity, nowMarkerPlacement) ? (
                <NowMarkerItem displayTime={displayTime} />
              ) : null}
              <li id={timelineActivityElementId(activity.id)} className="scroll-mt-24">
                <TimelineActivityNode
                  activity={activity}
                  actions={renderActivityActions(activity)}
                  isCurrent={activeIds.has(activity.id)}
                  isHighlighted={targetActivityId === activity.id}
                  onStatusChange={onUpdateStatus ? (status) => onUpdateStatus(activity, status) : undefined}
                />
              </li>
              {isNowMarkerAfter(activity, nowMarkerPlacement) ? (
                <NowMarkerItem displayTime={displayTime} />
              ) : null}
            </Fragment>
          ))}
        </ol>
      </div>
    );
  }

  function renderSectionManagementActions() {
    if (!editor) return null;

    return (
      <>
        <IconButton
          label={`Edit ${section.label}`}
          onClick={() => editor.openSectionModal({ kind: "edit", section })}
        >
          <Pencil className="size-3" />
        </IconButton>
        {canDeleteDay(section) && (
          <IconButton
            label={`Delete ${section.label}`}
            variant="destructive"
            onClick={() => editor.setDeleteDialog({ kind: "section", section })}
          >
            <Trash2 className="size-3" />
          </IconButton>
        )}
      </>
    );
  }

  const groups = groupActivitiesForDay(section.activities);
  const isToday = section.section_date === now.date;
  const nowMarkerPlacement: NowMarkerPlacement = isToday
    ? getNowMarkerPlacement(groups.timeline, data.trip_timezone, now.instant)
    : { kind: "none" };
  const activeIds = isToday
    ? getActiveActivityIds(groups.timeline, now.minutes)
    : EMPTY_ACTIVE_IDS;

  const sectionIndex = data.sections.findIndex((item) => item.id === section.id);
  const previousSection = sectionIndex > 0 ? data.sections[sectionIndex - 1] : null;
  const nextSection =
    sectionIndex >= 0 && sectionIndex < data.sections.length - 1
      ? data.sections[sectionIndex + 1]
      : null;
  const datePosition = sectionPositionLabel(section.section_date, data.trip_timezone);
  const headingId = `timeline-day-detail-${section.id}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button asChild size="sm">
          <Link href={links.overview()}>
            <ArrowLeft className="size-4" />
            Back to timeline
          </Link>
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          {previousSection && (
            <Button asChild size="sm" variant="outline">
              <Link href={links.day(previousSection.id)}>
                Previous day
              </Link>
            </Button>
          )}
          {nextSection && (
            <Button asChild size="sm" variant="outline">
              <Link href={links.day(nextSection.id)}>
                Next day
              </Link>
            </Button>
          )}
        </div>
      </div>

      <section
        aria-labelledby={headingId}
        className={cn(
          "overflow-hidden rounded-lg border bg-background shadow-xs",
          datePosition === "Today" ? "border-primary/35" : "border-border/70",
        )}
      >
        <header
          className={cn(
            "border-b px-4 py-4",
            datePosition === "Today"
              ? "border-primary/15 bg-primary/[0.035]"
              : "border-border/70 bg-muted/20",
          )}
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Day Detail
                </p>
                <span aria-hidden="true" className="size-1 rounded-full bg-muted-foreground/40" />
                <SectionDateBadge
                  sectionDate={section.section_date}
                  datePosition={datePosition}
                />
              </div>
              <div className="min-w-0">
                <h3 id={headingId} className="truncate text-xl font-semibold leading-tight text-foreground">
                  {section.label}
                </h3>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {renderSectionManagementActions()}
              {editor && (
                <Button
                  type="button"
                  size="xs"
                  onClick={() => editor.openActivityModal({ kind: "create", sectionId: section.id })}
                >
                  <Plus aria-hidden="true" className="size-3" />
                  Add activity
                </Button>
              )}
            </div>
          </div>
        </header>

        <div
          className={cn(
            "px-3 py-4 sm:px-4",
            datePosition === "Today" ? "bg-primary/[0.015]" : "bg-muted/10",
          )}
        >
          {section.activities.length === 0 ? (
            <p className="rounded-md border border-dashed border-border/70 bg-background/70 px-3 py-5 text-center text-xs text-muted-foreground">
              No activities yet.
            </p>
          ) : (
            <div className="space-y-4">
              {renderActivityGroup("All-day", groups.allDay)}
              {renderActivityGroup("Timeline", groups.timeline, nowMarkerPlacement, activeIds, now.displayTime)}
              {renderActivityGroup("Flexible", groups.flexible)}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
