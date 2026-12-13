import { bffMe } from "@/features/auth/infrastructure/auth-api";
import type { TimelineActivity, TimelineResponse } from "@/features/trips/domain/types";
import { bffGetTimeline, bffGetTrip } from "@/features/trips/infrastructure/trips-api";
import { activityTime } from "@/features/trips/presentation/trip-today-model";
import { groupActivitiesForDay } from "@/features/trips/presentation/timeline-view-model";
import { accountId, readOffline, saveOffline } from "@/public/offline-store.js";
import { bindOfflineAccount } from "@/shared/offline/session";
import { requireOfflineShell } from "@/shared/offline/register";

function stop(activity: TimelineActivity) {
  const { location } = activity;
  return {
    title: activity.title, status: activity.status, time: activityTime(activity),
    place: location.place?.title || location.location_label || location.place?.address || "", meeting: activity.meeting_point,
  };
}

export function itinerarySnapshot(name: string, timeline: TimelineResponse) {
  return {
    name, timezone: timeline.trip_timezone,
    days: timeline.sections.map((section) => {
      const { allDay, timeline, flexible } = groupActivitiesForDay(section.activities);
      return { date: section.section_date, stops: [...allDay, ...timeline, ...flexible].map(stop) };
    }).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export async function saveItinerary(userId: string, tripId: string, passphrase: string, signal: AbortSignal) {
  const [state, owner] = await Promise.all([readOffline(), accountId(userId), requireOfflineShell()]);
  // The active tab can still hold an access token after a different tab signs in.
  const { user } = await bffMe(signal);
  if (user.id !== userId || user.requires_profile_setup) {
    await bindOfflineAccount(user.id);
    throw new Error("Account changed.");
  }
  const [detail, timeline] = await Promise.all([bffGetTrip(tripId, signal), bffGetTimeline(tripId, signal)]);
  signal.throwIfAborted();
  const viewer = detail.members.find((item) => item.user.id === userId);
  if (!viewer || detail.trip.id !== tripId || detail.my_membership.status !== "ACTIVE" ||
      !["PLANNING", "ONGOING"].includes(detail.trip.status) || detail.trip.timezone !== timeline.trip_timezone) {
    throw new Error("Trip unavailable.");
  }
  const membership = await accountId(viewer.membership_id);
  return saveOffline(state, owner, tripId, membership, passphrase, itinerarySnapshot(detail.trip.name, timeline), signal);
}
