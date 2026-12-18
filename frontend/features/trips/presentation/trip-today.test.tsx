import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverviewNextStep } from "./overview-next-step";
import { OverviewRulerProvider } from "./overview-day-ruler-state";
import { useMinuteClock } from "./timeline-now";
import { buildTimelineActivity as stop, buildTimelineResponse, buildTimelineSection } from "./timeline-test-helpers";
import { useTimelineData } from "./trip-tab-data";
import { tripToday } from "./trip-today-model";

const trip = { start_date: "2026-06-01", end_date: "2026-06-02" };
const membership = { role: "MEMBER", status: "ACTIVE" };
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
vi.mock("@/features/auth/application/auth-context", () => ({ useAuth: () => ({ user: { id: "me" } }) }));
vi.mock("./trip-context", () => ({
  useTripContext: () => ({ tripId: "kyoto", data: { trip, my_membership: membership } }),
}));
vi.mock("./trip-tab-data", () => ({ useTimelineData: vi.fn() }));

const day = buildTimelineSection({ activities: [
  stop({ id: "a", title: "Meet", start_time: "00:00:00", meeting_point: "Gate B", assignee_scope: "USER",
    assignee: { id: "me", display_name: "Sam", identify_tag: null } }),
  stop({ id: "b", title: "Walk", time_mode: "ALL_DAY", start_time: null, assignee_scope: "EVERYONE" }),
] });
const data = { ...buildTimelineResponse({ sections: [day] }), trip_timezone: "Asia/Tokyo" };
const ready = { data, preview: false, loading: false, error: null, reload: vi.fn(), externalRevision: 0 };

function Expanded() {
  const now = useMinuteClock();
  return <OverviewNextStep tripId="kyoto" status="ONGOING" canEdit={false} now={now} />;
}

describe("trip-local Today", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    history.replaceState(null, "", "/");
    membership.status = "ACTIVE";
  });

  it("starts open and remembers an explicit collapse across reads and tab changes in this membership only", () => {
    const read = vi.mocked(useTimelineData).mockReturnValue(ready);
    const visit = (overview: boolean, key = "first") => (
      <OverviewRulerProvider key={key}>{overview && <Expanded />}</OverviewRulerProvider>
    );
    const toggle = () => screen.getByRole("button", { name: "Today" });
    const panel = () => screen.queryByRole("region", { name: /^Today/ });
    const length = history.length;
    const view = render(visit(true));
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(panel()).toBeVisible();
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(panel()).toBeNull();
    read.mockReturnValue({ ...ready, loading: true });
    view.rerender(visit(true));
    expect(screen.queryByRole("button", { name: "Today" })).toBeNull();
    read.mockReturnValue(ready);
    view.rerender(visit(true));
    expect(panel()).toBeNull();
    view.rerender(visit(false));
    view.rerender(visit(true));
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle());
    expect(panel()).toBeVisible();
    fireEvent.click(toggle());
    view.rerender(visit(true, "new-membership"));
    expect(panel()).toBeVisible();
    expect(history.length).toBe(length);
    expect(window.location.search).toBe("");
    expect(ready.reload).not.toHaveBeenCalled();
  });

  it("honours an explicit Today link and allows closing it without losing unrelated URL state", () => {
    vi.mocked(useTimelineData).mockReturnValue(ready);
    const view = render(<Expanded />);
    const toggle = screen.getByRole("button", { name: "Today" });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    history.replaceState(null, "", "/trips/kyoto/overview?other=1&today=1#schedule");
    const length = history.length;
    view.rerender(<Expanded />);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(window.location.search).toBe("?other=1");
    expect(window.location.hash).toBe("#schedule");
    expect(history.length).toBe(length);
    expect(ready.reload).not.toHaveBeenCalled();
  });

  it("changes at midnight, not one minute after mount, and reconciles on return", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-31T14:59:59.500Z"));
    vi.mocked(useTimelineData).mockReturnValue(ready);
    render(<Expanded />);
    const today = within(screen.getByRole("region", { name: /^Today/ }));
    expect(today.getByText(/outside the trip/)).toBeVisible();
    expect(today.queryByText("Meet")).toBeNull();
    act(() => vi.advanceTimersByTime(500));
    expect(today.getByText("00:00 · Asia/Tokyo")).toBeVisible();
    expect(today.getByText("Now")).toBeVisible();
    expect(today.getByText("Assigned to you")).toBeVisible();
    expect(today.getByText("Everyone")).toBeVisible();
    expect(today.getByText(/Gate B/)).toBeVisible();
    expect(today.getByRole("link", { name: "Meet" })).toHaveAttribute("href", "/trips/kyoto/timeline?activity=a");
    expect(today.queryByRole("link", { name: /directions/i })).toBeNull();
    expect(ready.reload).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2026-06-01T15:01:00Z"));
    fireEvent(document, new Event("visibilitychange"));
    expect(ready.reload).toHaveBeenCalledOnce();
    expect(today.getByText(/No activities planned/)).toBeVisible();
    expect(today.queryByText("Assigned to you")).toBeNull();
  });

  it("drops private rows during refresh, failure, retry and membership loss", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T03:00:00Z"));
    const read = vi.mocked(useTimelineData).mockReturnValue(ready);
    const { rerender } = render(<Expanded />);
    expect(screen.getByText(/Gate B/)).toBeVisible();
    for (const pending of [{ preview: true }, { loading: true }, { error: "Failed" }]) {
      read.mockReturnValue({ ...ready, ...pending });
      rerender(<Expanded />);
      expect(screen.queryByText(/Gate B/)).toBeNull();
    }
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(ready.reload).toHaveBeenCalledOnce();
    read.mockReturnValue(ready);
    rerender(<Expanded />);
    expect(screen.getByText(/Gate B/)).toBeVisible();
    membership.status = "REMOVED";
    rerender(<Expanded />);
    expect(screen.queryByText(/Gate B/)).toBeNull();
  });

  it("trusts refreshed section dates after the captain extends the trip", () => {
    const oldDates = { start_date: "2026-05-30", end_date: "2026-05-31" };
    const now = new Date("2026-06-01T00:00:00Z");
    const schedule = tripToday(data, oldDates, now);
    expect(schedule.outside).toBe(false);
    expect(schedule.groups.flatMap(([, rows]) => rows)).toContain(day.activities[0]);
    expect(tripToday({ ...data, sections: [] }, oldDates, now).outside).toBe(true);
  });

  it("shows the current meeting on Overview while Today also shows the next start", () => {
    const section = buildTimelineSection({ activities: [
      stop({ id: "b", title: "Boat", start_time: "23:15" }),
      stop({ id: "a", title: "Walk", time_mode: "TIME_RANGE", start_time: "21:30", end_time: "23:00" }),
    ] });
    vi.mocked(useTimelineData).mockReturnValue({ ...ready, data: buildTimelineResponse({ sections: [section] }) });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T14:35:00Z"));
    render(<Expanded />);
    const schedule = within(screen.getByRole("region", { name: "Trip schedule" }));
    const today = screen.getByRole("region", { name: /^Today/ });
    expect(schedule.getByText("Now 21:35")).toBeVisible();
    expect(schedule.getByText("Walk")).toBeVisible();
    expect(today).toHaveTextContent(/Now\s*21:30–23:00\s*Walk.*Up next\s*23:15\s*Boat/);
    vi.setSystemTime(new Date("2026-06-01T16:15:59Z"));
    fireEvent(document, new Event("visibilitychange"));
    expect(schedule.getByText("Boat")).toBeVisible();
    expect(schedule.getByText("Now")).toBeVisible();
    expect(today).toHaveTextContent(/Now\s*23:15\s*Boat.*Earlier\s*21:30–23:00\s*Walk/);
  });

  it("keeps overlapping ranges and tied starts together without reviving closed activities", () => {
    const section = buildTimelineSection({ activities: [
      stop({ id: "later", start_time: "12:00" }),
      stop({ id: "a", start_time: "08:00", time_mode: "TIME_RANGE", end_time: "10:00" }),
      stop({ id: "b", start_time: "08:45", time_mode: "TIME_RANGE", end_time: "09:30" }),
      stop({ id: "past", start_time: "08:00", time_mode: "TIME_RANGE", end_time: "09:00" }),
      stop({ id: "closed", status: "DONE" }), stop({ id: "cancelled", status: "CANCELLED" }),
      stop({ id: "manual", time_mode: "FLEXIBLE", start_time: null, status: "IN_PROGRESS" }),
      stop({ id: "next", start_time: "11:00" }), stop({ id: "tie", start_time: "11:00" }),
      stop({ id: "flex", time_mode: "FLEXIBLE", start_time: null }),
    ] });
    const now = new Date("2026-06-01T00:00:00Z");
    const { groups } = tripToday({ ...data, sections: [section] }, trip, now);
    expect(groups.map(([label, items]) => [label, items.map((item) => item.id)])).toEqual([
      ["Now", ["a", "b", "manual"]], ["Up next", ["next", "tie"]], ["Later", ["later"]],
      ["Anytime", ["flex"]], ["Earlier", ["past"]], ["Completed", ["closed"]], ["Cancelled", ["cancelled"]],
    ]);
    expect(tripToday({ ...data, sections: [{ ...section, is_in_trip_range: false }] }, trip, now))
      .toMatchObject({ outside: true, groups: [] });
  });

  it.each([
    ["2026-03-08T06:59Z", "01:59", "Up next"], ["2026-03-08T07:00Z", "03:00", "Now"],
    ["2026-11-01T05:30Z", "01:30", "Up next"], ["2026-11-01T06:30Z", "01:30", "Up next"],
  ])("reads the local wall clock at %s", (instant, time, label) => {
    const date = instant.slice(0, 10);
    const section = buildTimelineSection({ section_date: date, activities: [stop({ start_time: "03:00" })] });
    const result = tripToday({ ...data, sections: [section], trip_timezone: "America/New_York" },
      { start_date: date, end_date: date }, new Date(instant));
    expect(result.displayTime).toBe(time);
    expect(result.groups[0][0]).toBe(label);
  });
});
