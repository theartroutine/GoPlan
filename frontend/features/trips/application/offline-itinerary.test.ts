import { expect, it } from "vitest";
import { confirmedAuthLoss } from "@/shared/offline/session";
import { itinerarySnapshot } from "./offline-itinerary";
import {
  buildTimelineActivity, buildTimelineResponse, buildTimelineSection,
} from "@/features/trips/presentation/timeline-test-helpers";

it("projects only trip-local display fields and sorts days and times without changing the source", () => {
  const stop = buildTimelineActivity({
    booking_reference: "exclude", contact_name: "exclude", contact_phone: "exclude", note: "exclude",
    external_link: "exclude", meeting_point: "Gate",
    location: { location_label: "Pier", location_note: "exclude", place: null, location_mode: "MANUAL", open_url: "exclude" },
  });
  const sections = [
    buildTimelineSection({ section_date: "2026-06-02", label: "exclude", activities: [
      stop, buildTimelineActivity({ time_mode: "ALL_DAY" }), buildTimelineActivity({ time_mode: "FLEXIBLE" }),
      buildTimelineActivity({ time_mode: "TIME_RANGE", start_time: "07:00:00", end_time: "08:30:00" }),
    ] }),
    buildTimelineSection(),
  ];
  const snapshot = itinerarySnapshot("Journey", buildTimelineResponse({ sections }));
  expect(snapshot.days.map((day) => day.date)).toEqual(["2026-06-01", "2026-06-02"]);
  expect(snapshot.days[1].stops.map((item) => item.time)).toEqual(["All day", "07:00–08:30", "09:00", "Flexible"]);
  expect(snapshot.days[1].stops[2]).toEqual({
    title: "Sample activity", status: "UPCOMING", time: "09:00", place: "Pier", meeting: "Gate",
  });
  expect(JSON.stringify(snapshot)).not.toContain("exclude");
  expect(sections[0].activities[0]).toBe(stop);
});

it("keeps a separate meeting point and ignores stale map data or a repeated destination", () => {
  const location = {
    location_label: "Faifo Coffee", location_note: "exclude", location_mode: "MANUAL" as const, open_url: null,
    place: { title: "Old venue", address: "", provider: "here" as const, provider_id: "external", lat: null, lng: null },
  };
  const activities = ["Nhà Minh", " FAIFO   Coffee "].map((meeting_point, position) =>
    buildTimelineActivity({ location, meeting_point, position, id: String(position) }));
  const snapshot = itinerarySnapshot("Journey", buildTimelineResponse({
    sections: [buildTimelineSection({ activities })],
  }));
  expect(snapshot.days[0].stops.map(({ place, meeting }) => [place, meeting])).toEqual([
    ["Faifo Coffee", "Nhà Minh"], ["Faifo Coffee", ""],
  ]);
});

it("distinguishes a confirmed session loss from transient failures and denied writes", () => {
  const failure = (status: number, code?: string) => ({ response: { status, data: { code } } });
  expect(confirmedAuthLoss(failure(401))).toBe(true);
  expect(confirmedAuthLoss(failure(401, "session_expired"))).toBe(true);
  for (const error of [
    new Error(), failure(401, "refresh_auth_soft_failed"), failure(403), failure(429), failure(503),
  ]) expect(confirmedAuthLoss(error)).toBe(false);
});
