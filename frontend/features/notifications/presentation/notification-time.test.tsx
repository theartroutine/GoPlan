import { render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Pin the viewer's zone before any formatter is built.
const previousZone = vi.hoisted(() => {
  const zone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  return zone;
});

import type { Notification } from "@/features/notifications/domain/types";
import { NotificationItem } from "@/features/notifications/presentation/notification-item";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

afterAll(() => {
  if (previousZone === undefined) delete process.env.TZ;
  else process.env.TZ = previousZone;
});

// Ten days before "now": 01:30 on 11 Dec in Tokyo, 08:30 on 10 Dec in Los Angeles.
const CREATED_AT = "2026-12-10T16:30:00Z";

function note(overrides: Partial<Notification>): Notification {
  return {
    id: "notification-1",
    notification_type: "TRIP_CANCELLED",
    actor: null,
    payload: {},
    is_read: true,
    read_at: CREATED_AT,
    created_at: CREATED_AT,
    ...overrides,
  };
}

function renderItem(notification: Notification) {
  return render(<NotificationItem notification={notification} onMarkRead={vi.fn()} />);
}

describe("notification absolute times", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows each trip notification in its own trip's zone", () => {
    renderItem(note({
      id: "tokyo",
      payload: { trip_id: "trip-tokyo", trip_name: "Kyoto", trip_timezone: "Asia/Tokyo" },
    }));
    renderItem(note({
      id: "paris",
      notification_type: "TRIP_MEMBER_REMOVED",
      payload: { trip_id: "trip-paris", trip_name: "Paris", trip_timezone: "Europe/Paris" },
    }));

    expect(screen.getByText("12/11/2026, 01:30 AM")).toBeInTheDocument();
    expect(screen.getByText("12/10/2026, 05:30 PM")).toBeInTheDocument();
  });

  it("uses the trip zone for timeline reminders without changing the activity time", () => {
    renderItem(note({
      notification_type: "TRIP_TIMELINE_REMINDER",
      payload: {
        trip_id: "trip-tokyo",
        trip_name: "Kyoto",
        trip_timezone: "Asia/Tokyo",
        activity_id: "activity-1",
        activity_title: "Temple walk",
        section_label: "Day 2",
        activity_date: "2026-12-11",
        activity_time: "09:00",
        location_label: "",
      },
    }));

    expect(screen.getByText("Day 2 · 2026-12-11 · 09:00")).toBeInTheDocument();
    expect(screen.getByText("12/11/2026, 01:30 AM")).toBeInTheDocument();
  });

  it("names the viewer's zone for an older trip notification without a trip zone", () => {
    renderItem(note({ payload: { trip_id: "trip-old", trip_name: "Old trip" } }));

    expect(screen.getByText("12/10/2026, 08:30 AM PST")).toBeInTheDocument();
  });

  it("keeps friend notifications in the viewer's zone", () => {
    renderItem(note({ notification_type: "FRIEND_ACCEPTED", payload: {} }));

    expect(screen.getByText("12/10/2026, 08:30 AM")).toBeInTheDocument();
  });
});
