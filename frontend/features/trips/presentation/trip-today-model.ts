import type { TimelineActivity, TimelineResponse, TripDetail } from "@/features/trips/domain/types";
import { getActiveActivityIds, groupActivitiesForDay, localDateParts } from "./timeline-view-model";

export function activityTime(activity: TimelineActivity) {
  if (activity.time_mode === "ALL_DAY") return "All day";
  if (activity.time_mode === "FLEXIBLE") return "Flexible";
  return [activity.start_time, activity.end_time].filter(Boolean).map((t) => t?.slice(0, 5)).join("–");
}

export function tripToday(
  data: TimelineResponse,
  trip: Pick<TripDetail, "start_date" | "end_date">,
  now: Date,
) {
  const { date, displayTime, minutes } = localDateParts(data.trip_timezone, now);
  const day = data.sections.find((section) => section.section_date === date);
  // Timeline may have refreshed since the trip details were loaded.
  const outside = day ? !day.is_in_trip_range : date < trip.start_date || date > trip.end_date;
  const { timeline, allDay, flexible } = groupActivitiesForDay(outside ? [] : day?.activities ?? []);
  const active = getActiveActivityIds(timeline, minutes);
  const groups: Record<string, TimelineActivity[]> = {
    Now: [], "Up next": [], Later: [], Anytime: [], Earlier: [], Completed: [], Cancelled: [],
  };

  // Use Timeline's wall-clock precision. A point stop lasts one displayed minute.
  for (const item of [...timeline, ...allDay, ...flexible]) {
    const start = item.start_time?.slice(0, 5);
    if (item.status === "CANCELLED") groups.Cancelled.push(item);
    else if (item.status === "DONE") groups.Completed.push(item);
    else if (item.status === "IN_PROGRESS" || active.has(item.id) || start === displayTime) {
      groups.Now.push(item);
    } else if (!start) groups.Anytime.push(item);
    else if (start < displayTime) groups.Earlier.push(item);
    else if (!groups["Up next"].length || groups["Up next"][0].start_time?.slice(0, 5) === start) {
      groups["Up next"].push(item);
    } else groups.Later.push(item);
  }
  return { date, displayTime, outside, groups: Object.entries(groups).filter(([, rows]) => rows.length) };
}
