import type { TimelineSection } from "@/features/trips/domain/types";
import { groupActivitiesForDay, localDateParts } from "@/features/trips/presentation/timeline-view-model";

export function nextOverviewActivity(sections: TimelineSection[], timezone: string, now: Date) {
  const { date, displayTime } = localDateParts(timezone, now);

  // Django returns one section per day, ordered by date. Within a day the
  // position is manual, so use Timeline's clock order for scheduled stops.
  for (const section of sections) {
    const day = section.section_date;
    if (day < date || !section.is_in_trip_range) continue;

    const open = section.activities.filter(
      (item) => item.status !== "DONE" && item.status !== "CANCELLED",
    );
    const current = day === date && open.find((item) => item.status === "IN_PROGRESS");
    if (current) return { day, activity: current, current: true };

    const { timeline, allDay, flexible } = groupActivitiesForDay(open);
    const scheduled = timeline.find((item) => {
      if (day > date) return true;
      if (item.end_time) return item.end_time.slice(0, 5) > displayTime;
      return item.start_time && item.start_time.slice(0, 5) >= displayTime;
    });
    const activity = scheduled ?? allDay[0] ?? flexible[0];
    if (activity) {
      const started = day === date && activity.start_time != null &&
        activity.start_time.slice(0, 5) <= displayTime;
      return { day, activity, current: started };
    }
  }
  return null;
}
