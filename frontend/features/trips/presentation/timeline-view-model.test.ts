import { describe, expect, it } from "vitest";
import { nextOverviewActivity } from "./overview-next-activity";

import {
  buildTimelineActivity,
  buildTimelineSection,
} from "@/features/trips/presentation/timeline-test-helpers";
import {
  formatSectionDate,
  getActiveActivityIds,
  getNowMarkerPlacement,
  groupActivitiesForDay,
} from "@/features/trips/presentation/timeline-view-model";

describe("timeline view model helpers", () => {
  it("groups activities by schedule mode", () => {
    const groups = groupActivitiesForDay([
      buildTimelineActivity({ id: "flex", title: "Coffee", time_mode: "FLEXIBLE", start_time: null, end_time: null, position: 2 }),
      buildTimelineActivity({ id: "all-day", title: "Museum", time_mode: "ALL_DAY", position: 1 }),
      buildTimelineActivity({ id: "range", title: "Dinner", time_mode: "TIME_RANGE", start_time: "18:00:00", end_time: "20:00:00", position: 0 }),
      buildTimelineActivity({ id: "at-time", title: "Flight", time_mode: "AT_TIME", start_time: "09:00:00", position: 1 }),
    ]);

    expect(groups.allDay.map((activity) => activity.id)).toEqual(["all-day"]);
    expect(groups.timeline.map((activity) => activity.id)).toEqual(["at-time", "range"]);
    expect(groups.flexible.map((activity) => activity.id)).toEqual(["flex"]);
  });

  it("places now inside a time range", () => {
    const placement = getNowMarkerPlacement(
      [
        buildTimelineActivity({
          id: "range",
          time_mode: "TIME_RANGE",
          start_time: "09:00:00",
          end_time: "11:00:00",
        }),
      ],
      "Asia/Ho_Chi_Minh",
      new Date("2026-06-01T03:00:00.000Z"),
    );

    expect(placement).toEqual({ kind: "inside", activityId: "range" });
  });

  it("does not place now inside a time range at the end boundary", () => {
    const placement = getNowMarkerPlacement(
      [
        buildTimelineActivity({
          id: "range",
          time_mode: "TIME_RANGE",
          start_time: "09:00:00",
          end_time: "11:00:00",
        }),
      ],
      "Asia/Ho_Chi_Minh",
      new Date("2026-06-01T04:00:00.000Z"),
    );

    expect(placement).toEqual({ kind: "after", activityId: "range" });
  });

  it("places now before, between, and after scheduled activities", () => {
    const activities = [
      buildTimelineActivity({ id: "breakfast", time_mode: "AT_TIME", start_time: "08:00:00", position: 0 }),
      buildTimelineActivity({ id: "lunch", time_mode: "AT_TIME", start_time: "12:00:00", position: 1 }),
    ];

    expect(
      getNowMarkerPlacement(activities, "Asia/Ho_Chi_Minh", new Date("2026-06-01T00:30:00.000Z")),
    ).toEqual({ kind: "before", activityId: "breakfast" });
    expect(
      getNowMarkerPlacement(activities, "Asia/Ho_Chi_Minh", new Date("2026-06-01T03:00:00.000Z")),
    ).toEqual({
      kind: "between",
      previousActivityId: "breakfast",
      nextActivityId: "lunch",
    });
    expect(
      getNowMarkerPlacement(activities, "Asia/Ho_Chi_Minh", new Date("2026-06-01T06:00:00.000Z")),
    ).toEqual({ kind: "after", activityId: "lunch" });
  });

  it("places now before an at-time activity when local minutes equal the start time", () => {
    const placement = getNowMarkerPlacement(
      [
        buildTimelineActivity({
          id: "breakfast",
          time_mode: "AT_TIME",
          start_time: "08:00:00",
        }),
      ],
      "Asia/Ho_Chi_Minh",
      new Date("2026-06-01T01:00:00.000Z"),
    );

    expect(placement).toEqual({ kind: "before", activityId: "breakfast" });
  });
});

describe("getActiveActivityIds", () => {
  it("returns IDs of all TIME_RANGE activities that cover the current minute", () => {
    const activities = [
      buildTimelineActivity({ id: "a", time_mode: "TIME_RANGE", start_time: "09:00:00", end_time: "12:00:00" }),
      buildTimelineActivity({ id: "b", time_mode: "TIME_RANGE", start_time: "10:00:00", end_time: "14:00:00" }),
      buildTimelineActivity({ id: "c", time_mode: "TIME_RANGE", start_time: "14:00:00", end_time: "16:00:00" }),
    ];
    // 11:00 = 660 min — a and b overlap here, c has not started
    expect(getActiveActivityIds(activities, 660)).toEqual(new Set(["a", "b"]));
  });

  it("treats the end boundary as exclusive", () => {
    const activities = [
      buildTimelineActivity({ id: "a", time_mode: "TIME_RANGE", start_time: "09:00:00", end_time: "11:00:00" }),
    ];
    // exactly 11:00 = 660 min — activity just ended, should not be active
    expect(getActiveActivityIds(activities, 660)).toEqual(new Set());
  });

  it("includes an activity that starts exactly at the current minute", () => {
    const activities = [
      buildTimelineActivity({ id: "a", time_mode: "TIME_RANGE", start_time: "11:00:00", end_time: "13:00:00" }),
    ];
    // exactly 11:00 = 660 min — start boundary is inclusive
    expect(getActiveActivityIds(activities, 660)).toEqual(new Set(["a"]));
  });

  it("ignores AT_TIME, ALL_DAY, and FLEXIBLE activities", () => {
    const activities = [
      buildTimelineActivity({ id: "at", time_mode: "AT_TIME", start_time: "11:00:00", end_time: null }),
      buildTimelineActivity({ id: "all", time_mode: "ALL_DAY", start_time: null, end_time: null }),
      buildTimelineActivity({ id: "flex", time_mode: "FLEXIBLE", start_time: null, end_time: null }),
    ];
    expect(getActiveActivityIds(activities, 660)).toEqual(new Set());
  });

  it("returns an empty set when no activity is active", () => {
    const activities = [
      buildTimelineActivity({ id: "a", time_mode: "TIME_RANGE", start_time: "09:00:00", end_time: "10:00:00" }),
    ];
    // 14:00 = 840 min — activity ended hours ago
    expect(getActiveActivityIds(activities, 840)).toEqual(new Set());
  });

  it("handles null start_time or end_time without throwing", () => {
    const activities = [
      buildTimelineActivity({ id: "a", time_mode: "TIME_RANGE", start_time: null, end_time: "12:00:00" }),
      buildTimelineActivity({ id: "b", time_mode: "TIME_RANGE", start_time: "09:00:00", end_time: null }),
    ];
    expect(getActiveActivityIds(activities, 660)).toEqual(new Set());
  });

  it("returns an empty set for an empty activities array", () => {
    expect(getActiveActivityIds([], 660)).toEqual(new Set());
  });
});

describe("formatSectionDate", () => {
  it("formats a date as weekday, short month, day, year", () => {
    expect(formatSectionDate("2026-06-01")).toBe("Mon, Jun 1, 2026");
  });

  it("formats end-of-month date correctly", () => {
    expect(formatSectionDate("2026-05-31")).toBe("Sun, May 31, 2026");
  });

  it("formats a date in January", () => {
    expect(formatSectionDate("2026-01-15")).toBe("Thu, Jan 15, 2026");
  });
});

describe("next meeting shared by the agenda and trip overview", () => {
  const instant = new Date("2026-06-01T07:00:00Z"); // 14:00 in Hội An
  const next = (sections: ReturnType<typeof buildTimelineSection>[]) =>
    nextOverviewActivity(sections, "Asia/Ho_Chi_Minh", instant);
  const morning = buildTimelineActivity({ id: "breakfast", start_time: "08:00" });
  const evening = buildTimelineActivity({ id: "dinner", start_time: "21:30" });
  const anytime = buildTimelineActivity({ id: "walk", time_mode: "FLEXIBLE", start_time: null });

  it("does not call breakfast the next stop in the afternoon", () => {
    expect(next([buildTimelineSection({ activities: [morning, evening] })])?.activity).toBe(evening);
  });

  it("breaks scheduled ties by position then ID like Dashboard, regardless of title", () => {
    const later = { ...evening, id: "a", title: "Bus", position: 1 };
    const first = { ...evening, id: "ddaa0000-0000-4000-8000-000000000000", title: "Walk" };
    const tied = { ...evening, id: "deaa0000-0000-4000-8000-000000000000", title: "Boat" };
    const day = buildTimelineSection({ activities: [later, tied, first] });
    expect(next([day])?.activity).toBe(first);
    expect(groupActivitiesForDay(day.activities).timeline).toEqual([first, tied, later]);
  });

  it("includes the start of an ongoing interval but excludes its end", () => {
    const visit = buildTimelineActivity({ time_mode: "TIME_RANGE", start_time: "14:00", end_time: "15:00" });
    expect(next([buildTimelineSection({ activities: [visit, evening] })])?.current).toBe(true);
    expect(next([buildTimelineSection({ activities: [
      { ...visit, start_time: "13:00", end_time: "14:00" }, evening,
    ] })])?.activity).toBe(evening);
  });

  it("keeps tomorrow's earliest scheduled stop independent of manual position", () => {
    const tomorrow = buildTimelineSection({ section_date: "2026-06-02", activities: [evening, anytime, morning] });
    expect(next([tomorrow])?.activity).toBe(morning);
  });

  it("excludes past, cancelled and completed activities", () => {
    expect(next([
      buildTimelineSection({ section_date: "2026-05-31", activities: [evening] }),
      buildTimelineSection({ activities: [morning, { ...anytime, status: "DONE" }, { ...evening, status: "CANCELLED" }] }),
    ])).toBeNull();
  });

  it("excludes days outside the trip and handles empty schedules", () => {
    expect(next([buildTimelineSection({ is_in_trip_range: false, activities: [evening] })])).toBeNull();
    expect(next([])).toBeNull();
  });

  it("keeps an untimed stop available once the timed schedule is over", () => {
    expect(next([buildTimelineSection({ activities: [morning, anytime] })])?.activity).toBe(anytime);
    const allDay = buildTimelineActivity({ time_mode: "ALL_DAY", start_time: null });
    expect(next([buildTimelineSection({ activities: [anytime, allDay] })])?.activity).toBe(allDay);
  });
});
