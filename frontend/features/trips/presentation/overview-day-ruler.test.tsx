import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TimelineActivity } from "@/features/trips/domain/types";
import { OverviewDayRuler } from "./overview-day-ruler";
import { OverviewRulerProvider } from "./overview-day-ruler-state";
import { buildTimelineActivity as stop, buildTimelineResponse, buildTimelineSection } from "./timeline-test-helpers";

const href = "/trips/one/timeline";
const now = new Date("2026-06-01T13:03:00Z");
const dinner = stop({
  id: "dinner", title: "Thả đèn hoa đăng", start_time: "21:30:00", meeting_point: "Cầu An Hội",
  assignee_scope: "USER", assignee: { id: "host", display_name: "Hà", identify_tag: null },
});
const breakfast = stop({ id: "breakfast", title: "Breakfast", start_time: "07:00:00", status: "DONE" });

function ruler(items: TimelineActivity[], instant = now, tomorrow: TimelineActivity[] = []) {
  const data = buildTimelineResponse({ sections: [
    buildTimelineSection({ activities: items }),
    buildTimelineSection({ section_date: "2026-06-02", activities: tomorrow }),
  ] });
  return <OverviewDayRuler data={data} now={instant} href={href} />;
}

const selected = () => within(screen.getByRole("group")).getByRole("button", { pressed: true });
const timeline = () => screen.getByRole("link", { name: "Open Timeline" });

describe("Overview day ruler", () => {
  beforeEach(() => {
    vi.spyOn(window, "ResizeObserver").mockImplementation(function (callback) {
      return {
        observe(target: Element) {
          if (target.getAttribute("aria-label") !== "Choose a stop in local time") return;
          callback([{ target, contentRect: new DOMRect(0, 0, 299, 70),
            contentBoxSize: [], borderBoxSize: [], devicePixelContentBoxSize: [] }], this);
        },
        disconnect() {},
        unobserve() {},
      };
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows the local clock across DST without redundant location or status copy", () => {
    const data = { ...buildTimelineResponse(), trip_timezone: "America/New_York" };
    const view = render(<OverviewDayRuler data={data} now={now} href={href} />);
    expect(screen.getByText("Now 09:03")).toBeVisible();
    view.rerender(<OverviewDayRuler data={data} now={new Date("2026-01-01T13:03Z")} href={href} />);
    expect(screen.getByText("Now 08:03")).toBeVisible();
    expect(screen.queryByText(/GMT/)).toBeNull();
    view.rerender(ruler([dinner]));
    expect(screen.queryByText("Up next")).toBeNull();
  });

  it("rechecks a lookup on return and follows a changed next stop or membership boundary", () => {
    const visit = (items: TimelineActivity[] | null, role = "member") => (
      <OverviewRulerProvider key={role}>{items && ruler(items)}</OverviewRulerProvider>
    );
    const view = render(visit([dinner, breakfast]));
    fireEvent.keyDown(selected(), { key: "ArrowLeft" });
    view.rerender(visit(null));
    view.rerender(visit([dinner, { ...breakfast, title: "New breakfast" }]));
    expect(screen.getByRole("heading", { name: "New breakfast" })).toBeVisible();
    view.rerender(visit([breakfast, { ...dinner, id: "other" }]));
    expect(timeline()).toHaveAttribute("href", href + "?activity=other");
    fireEvent.keyDown(selected(), { key: "ArrowLeft" });
    view.rerender(visit([breakfast, { ...dinner, id: "other" }], "captain"));
    expect(timeline()).toHaveAttribute("href", href + "?activity=other");
  });

  it("chooses in local clock order and restores the meeting and focus after reviewing a completed stop", () => {
    render(ruler([dinner, breakfast, stop({ id: "cancel", status: "CANCELLED", start_time: "21:00" })]));
    expect(screen.getByText("Now 20:03")).toBeVisible();
    expect(selected()).toHaveAccessibleName("21:30 Thả đèn hoa đăng");
    expect(screen.getByText("Cầu An Hội")).toBeVisible();
    expect(screen.getByText("Assigned to Hà")).toBeVisible();
    expect(timeline()).toHaveAttribute("href", href + "?activity=dinner");
    fireEvent.keyDown(selected(), { key: "ArrowLeft" });
    expect(screen.getByRole("heading", { name: "Breakfast" })).toBeVisible();
    expect(screen.getByText("Completed")).toBeVisible();
    expect(selected()).toHaveFocus();
    expect(timeline()).toHaveAttribute("href", href + "?activity=breakfast");
    fireEvent.click(screen.getByRole("button", { name: /Return to next stop/ }));
    expect(selected()).toHaveFocus();
    expect(timeline()).toHaveAttribute("href", href + "?activity=dinner");
  });

  it("keeps tied starts and nearby times reachable by picker and arrow key", async () => {
    render(ruler([
      dinner,
      stop({ id: "tour", title: "Market tour", position: 1, start_time: "21:30:00" }),
      stop({ id: "boat", title: "Boat", start_time: "21:31:00" }),
    ]));
    expect(selected()).toHaveAccessibleName(/3 stops/);
    fireEvent.click(selected());
    const picker = await screen.findByRole("dialog", { name: "Choose a stop" });
    fireEvent.click(within(picker).getByRole("button", { name: /Market tour/ }));
    expect(screen.getByRole("heading", { name: "Market tour" })).toBeVisible();
    expect(selected()).toHaveFocus();
    fireEvent.keyDown(selected(), { key: "ArrowRight" });
    expect(timeline()).toHaveAttribute("href", href + "?activity=boat");
    expect(selected()).toHaveFocus();
  });

  it("moves the active touch target to the chosen time and returns to the next stop", async () => {
    const range = stop({ ...breakfast, time_mode: "TIME_RANGE", status: "UPCOMING", end_time: "08:00" });
    const train = stop({ id: "train", title: "Train", start_time: "08:15" });
    render(ruler([range, train], new Date("2026-06-01T01:05Z")));
    expect(selected()).toHaveAccessibleName(/2 stops including 08:15 Train/);
    fireEvent.click(selected());
    const picker = await screen.findByRole("dialog", { name: "Choose a stop" });
    fireEvent.click(within(picker).getByRole("button", { name: /Breakfast/ }));
    expect(selected()).toHaveAccessibleName(/07:00–08:00 Breakfast/);
    expect(selected()).toHaveFocus();
    expect(screen.getByText("Earlier")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Return to next stop/ }));
    expect(selected()).toHaveAccessibleName(/08:15 Train/);
    expect(selected()).toHaveFocus();
  });

  it("keeps measured buttons and keyboard focus across a clock change without stealing it from Timeline", () => {
    const first = stop({ id: "one", title: "Meet", start_time: "20:03" });
    const activities = [breakfast, first, dinner];
    const view = render(ruler(activities));
    const track = screen.getByRole("group");
    const earlier = screen.getByRole("button", { name: /Breakfast/ });
    selected().focus();
    view.rerender(ruler(activities, new Date("2026-06-01T13:04Z")));
    expect(screen.getByRole("group")).toBe(track);
    expect(screen.getByRole("button", { name: /Breakfast/ })).toBe(earlier);
    expect(selected()).toHaveAccessibleName(/Thả đèn/);
    expect(selected()).toHaveFocus();
    const link = timeline();
    link.focus();
    view.rerender(ruler(activities, new Date("2026-06-01T14:31Z")));
    expect(link).toHaveFocus();
    expect(link).toHaveAttribute("id", "overview-stop-timeline");
  });

  it("closes the previous day's open picker even when tomorrow reuses its times", async () => {
    const today = [dinner, stop({ id: "second", start_time: "21:30", position: 1 })];
    const tomorrow = today.map((item) => ({ ...item, id: item.id + "-new" }));
    const view = render(ruler(today, now, tomorrow));
    fireEvent.click(selected());
    expect(await screen.findByRole("dialog")).toBeVisible();
    view.rerender(ruler(today, new Date("2026-06-01T17:00Z"), tomorrow));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(timeline()).toHaveAttribute("id", "overview-stop-dinner-new");
  });

  it("honours the range end, dates a future meeting and resets selection at midnight", () => {
    const range = stop({ ...dinner, time_mode: "TIME_RANGE", start_time: "20:00", end_time: "20:04" });
    const train = stop({ id: "train", title: "Train", start_time: "07:30:00" });
    const view = render(ruler([range, breakfast], now, [train]));
    expect(screen.getByText("Until 20:04")).toBeVisible();
    view.rerender(ruler([range, breakfast], new Date("2026-06-01T13:04Z"), [train]));
    expect(screen.getByText("Tue, Jun 2")).toBeVisible();
    expect(timeline()).toHaveAttribute("href", href + "?activity=train");
    expect(screen.queryByRole("button", { pressed: true })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Breakfast/ }));
    view.rerender(ruler([range, breakfast], new Date("2026-06-01T17:00Z"), [train]));
    expect(selected()).toHaveAccessibleName(/Train/);
    expect(screen.queryByRole("button", { name: /Breakfast/ })).toBeNull();
  });

  it("never invents a time or host, and drops a removed selection", () => {
    const anytime = stop({ id: "walk", title: "Walk", start_time: null, time_mode: "FLEXIBLE", status: "IN_PROGRESS" });
    const view = render(ruler([anytime, dinner]));
    expect(screen.getByText("Flexible")).toBeVisible();
    expect(screen.queryByText(/Assigned to/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Thả đèn/ }));
    expect(screen.getByRole("button", { name: /Return to current stop/ })).toBeVisible();
    view.rerender(ruler([]));
    expect(screen.getByText("No upcoming activities")).toBeVisible();
    expect(screen.queryByText("Cầu An Hội")).toBeNull();
    expect(timeline()).toHaveAttribute("href", href);
  });
});
