import { ArrowRight, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";

import type { TimelineResponse, TimelineSection } from "@/features/trips/domain/types";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { NowDivider, type TimelineNow } from "@/features/trips/presentation/timeline-now";
import {
  canDeleteDay,
  findNowDividerIndex,
  formatSectionDate,
  getOverviewHint,
  groupActivitiesForDay,
  sectionPositionLabel,
  type SectionDatePosition,
} from "@/features/trips/presentation/timeline-view-model";
import type { TimelineEditor } from "@/features/trips/presentation/use-timeline-actions";
import type { TimelineLinks } from "@/features/trips/presentation/use-timeline-navigation";

function timelineDotClass(datePosition: SectionDatePosition): string {
  if (datePosition === "Today")
    return "border-amber-500 bg-amber-500 ring-2 ring-amber-200/70 shadow-sm shadow-amber-300/40";
  if (datePosition === "Upcoming")
    return "border-sky-500 bg-sky-500 ring-2 ring-sky-100/70";
  return "border-stone-300 bg-stone-200/70 dark:border-stone-600 dark:bg-stone-700/60";
}

function daySurfaceTone(datePosition: SectionDatePosition): string {
  if (datePosition === "Today") return "from-amber-50 via-white to-orange-50/40";
  if (datePosition === "Upcoming") return "from-white to-sky-50/50";
  return "from-white to-stone-50/40";
}

function dayBorderTone(datePosition: SectionDatePosition): string {
  if (datePosition === "Today") return "border-amber-200/80";
  if (datePosition === "Upcoming") return "border-sky-200/70";
  return "border-border/50";
}

function dayLabelTone(datePosition: SectionDatePosition): string {
  if (datePosition === "Today") return "text-amber-700";
  if (datePosition === "Upcoming") return "text-sky-700";
  return "text-stone-500 dark:text-stone-400";
}

function dayHoverShadow(datePosition: SectionDatePosition): string {
  if (datePosition === "Today") return "hover:shadow-lg hover:shadow-amber-200/50";
  if (datePosition === "Upcoming") return "hover:shadow-lg hover:shadow-sky-200/40";
  return "hover:shadow-md hover:shadow-stone-200/50";
}

function dayLabelText(datePosition: SectionDatePosition): string {
  if (datePosition === "Today") return "Today";
  if (datePosition === "Upcoming") return "Coming up";
  return "Past";
}

export function TimelineOverview({ data, now, links, editor }: {
  data: TimelineResponse;
  now: TimelineNow;
  links: TimelineLinks;
  editor: TimelineEditor | null;
}) {
  const nowDividerIndex = findNowDividerIndex(data.sections, now.date);

  function renderOverviewSectionActions(section: TimelineSection) {
    if (!editor) return null;
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Day options"
            className="size-7 shrink-0 text-muted-foreground"
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => editor.openSectionModal({ kind: "edit", section })}>
            <Pencil className="size-3.5" />
            Edit day
          </DropdownMenuItem>
          {canDeleteDay(section) && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => editor.setDeleteDialog({ kind: "section", section })}
              >
                <Trash2 className="size-3.5" />
                Delete day
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return (
    <div className="space-y-3">
      {data.sections.map((section, index) => {
        const datePosition = sectionPositionLabel(section.section_date, data.trip_timezone);
        const formattedDate = formatSectionDate(section.section_date);
        const groups = groupActivitiesForDay(section.activities);
        const hint = getOverviewHint(groups, datePosition);
        const inProgressCount = section.activities.filter((a) => a.status === "IN_PROGRESS").length;
        const isEmpty = section.activities.length === 0;
        const dayHref = links.day(section.id);

        return (
          <Fragment key={section.id}>
            <section
              className={cn(
                "relative pl-7",
                isEmpty && datePosition === "Past" && "opacity-70",
              )}
            >
              <div
                aria-hidden="true"
                className="absolute bottom-[-0.75rem] left-[7px] top-5 w-px bg-gradient-to-b from-border via-border to-transparent"
              />
              <span
                aria-hidden="true"
                className={cn(
                  "absolute left-0 top-4 size-4 rounded-full border-2",
                  timelineDotClass(datePosition),
                )}
              />

              <Link
                href={dayHref}
                aria-label="Open day"
                className={cn(
                  "group relative block overflow-hidden rounded-2xl border bg-gradient-to-br p-4 transition-all duration-200 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                  dayBorderTone(datePosition),
                  daySurfaceTone(datePosition),
                  dayHoverShadow(datePosition),
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p
                      className={cn(
                        "text-[10px] font-bold uppercase tracking-[0.2em]",
                        dayLabelTone(datePosition),
                      )}
                    >
                      {dayLabelText(datePosition)}
                    </p>
                    <h3 className="mt-1 truncate text-base font-semibold leading-tight text-foreground">
                      {section.label}
                    </h3>
                    <p className="mt-0.5 text-xs text-foreground/60">{formattedDate}</p>
                  </div>

                  <div
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => event.stopPropagation()}
                    className="shrink-0"
                  >
                    {renderOverviewSectionActions(section)}
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  {isEmpty ? (
                    <span className="italic text-foreground/45">No activities yet</span>
                  ) : (
                    <>
                      {inProgressCount > 0 && (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-amber-700">
                          <span
                            aria-hidden="true"
                            className="size-1.5 animate-pulse rounded-full bg-amber-500"
                          />
                          {inProgressCount} in progress
                        </span>
                      )}
                      {groups.timeline.length > 0 && (
                        <span className="text-foreground/70">
                          {groups.timeline.length} scheduled
                        </span>
                      )}
                      {groups.allDay.length > 0 && (
                        <span className="text-foreground/70">
                          {groups.allDay.length} all-day
                        </span>
                      )}
                      {groups.flexible.length > 0 && (
                        <span className="text-foreground/70">
                          {groups.flexible.length} flexible
                        </span>
                      )}
                    </>
                  )}
                </div>

                <div className="mt-3 flex items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate text-foreground/75">
                    {hint ? (
                      <>
                        <strong
                          className={cn("font-semibold", dayLabelTone(datePosition))}
                        >
                          {hint.prefix}
                        </strong>
                        {` · ${hint.time ? `${hint.time} – ` : ""}${hint.title}`}
                      </>
                    ) : (
                      <span aria-hidden="true" className="text-foreground/30">
                        ·
                      </span>
                    )}
                  </span>
                  <ArrowRight
                    aria-hidden="true"
                    className="size-4 shrink-0 text-foreground/45 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-foreground/80"
                  />
                </div>
              </Link>
            </section>

            {index === nowDividerIndex && (
              <NowDivider
                label={section.label}
                displayTime={now.displayTime}
                href={links.now(section.id)}
              />
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
