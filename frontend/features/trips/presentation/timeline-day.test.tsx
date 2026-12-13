import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { TooltipProvider } from "@/shared/ui/tooltip";
import { TimelineActivityNode } from "./timeline-activity-node";
import { TimelineDay } from "./timeline-day";
import { buildTimelineActivity as stop, buildTimelineResponse, buildTimelineSection } from "./timeline-test-helpers";
import { localDateParts } from "./timeline-view-model";
import type { TimelineEditor } from "./use-timeline-actions";

const instant = new Date("2026-06-01T03:30:00Z");
function day(section = buildTimelineSection(), editor: TimelineEditor | null = null) {
  const data = buildTimelineResponse({
    sections: [section],
    permissions: { can_edit_timeline: !!editor, can_create_sections: !!editor, can_manage_custom_types: false },
  });
  return (
    <TooltipProvider>
      <TimelineDay data={data} section={section} now={{ instant, ...localDateParts(data.trip_timezone, instant) }}
        targetActivityId="target" editor={editor} />
    </TooltipProvider>
  );
}

it("edits the day from one pencil between the static heading and Today, never from the date", () => {
  const editor = { openActivityModal: vi.fn(), openSectionModal: vi.fn(), setDeleteDialog: vi.fn() };
  const section = buildTimelineSection();
  render(day(section, editor));
  const heading = screen.getByRole("heading", { name: "Day 1" });
  const edit = screen.getByRole("button", { name: "Edit Day 1" });
  const today = screen.getByText("Today");
  const date = screen.getByText("Mon, Jun 1");
  expect(heading.compareDocumentPosition(edit)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(edit.compareDocumentPosition(today)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(today.compareDocumentPosition(date)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(heading.querySelector("button, a")).toBeNull();
  expect(date.closest("button, a")).toBeNull();
  fireEvent.click(heading);
  fireEvent.click(date);
  expect(editor.openSectionModal).not.toHaveBeenCalled();
  fireEvent.click(edit);
  expect(editor.openSectionModal).toHaveBeenCalledExactlyOnceWith({ kind: "edit", section });
});

it("keeps an addressable local Now even on an empty or untimed day", () => {
  const view = render(day());
  const marker = () => screen.getByRole("separator", { name: "Current time: 10:30" }).closest("#timeline-now-marker");
  expect(marker()).toHaveAttribute("tabindex", "-1");
  expect(screen.getByRole("heading", { name: "Day 1" })).toHaveAttribute("tabindex", "-1");
  const activities = [
    stop({ id: "all", title: "Park", start_time: null, time_mode: "ALL_DAY" }),
    stop({ id: "flex", title: "Swim", start_time: null, time_mode: "FLEXIBLE" }),
  ];
  view.rerender(day(buildTimelineSection({ activities })));
  const now = marker();
  if (!now) throw new Error("Missing local time marker");
  expect(now).toBeVisible();
  expect(screen.getByText("Park").compareDocumentPosition(now)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.getByText("Swim").compareDocumentPosition(now)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
  view.rerender(day(buildTimelineSection({ section_date: "2026-06-02", activities })));
  expect(screen.queryByRole("separator")).toBeNull();
});

it("keeps the ordered range, reminder and focal target together without exposing editing controls", () => {
  render(day(buildTimelineSection({ activities: [
    stop({ id: "later", title: "Lunch", start_time: "12:00" }),
    stop({ id: "target", title: "Museum", start_time: "10:00", end_time: "11:00", time_mode: "TIME_RANGE",
      reminder_offsets_minutes: [1440, 120, 30], capabilities: { can_edit: true, can_delete: true, can_update_status: true } }),
  ] })));
  const row = document.getElementById("timeline-activity-target");
  if (!row) throw new Error("Missing target row");
  expect(row).toHaveAttribute("tabindex", "-1");
  expect(row.previousElementSibling).toHaveAttribute("id", "timeline-now-marker");
  expect(row.nextElementSibling).toHaveTextContent("Lunch");
  expect(within(row).getByText("10:00")).toHaveAttribute("datetime", "10:00");
  expect(within(row).getByText("11:00")).toHaveAttribute("datetime", "11:00");
  expect(row).toHaveTextContent("1d, 2h, 30m before");
  expect(within(row).queryByRole("button")).toBeNull();
});

it("keeps preparation days editable without the planning-only date guard", () => {
  const editor = { openActivityModal: vi.fn(), openSectionModal: vi.fn(), setDeleteDialog: vi.fn() };
  render(day(buildTimelineSection({ id: "prep", is_in_trip_range: false, label: "Preparation" }), editor));
  fireEvent.click(screen.getByRole("button", { name: "Add activity to Preparation" }));
  expect(editor.openActivityModal).toHaveBeenCalledExactlyOnceWith({ kind: "create", sectionId: "prep" });
});

it("shows one meeting location, preserves separate notes and ignores stale manual map links", () => {
  const activity = stop({ meeting_point: "Gate B", location: {
    location_mode: "STRUCTURED", location_label: "Gate B", location_note: "Across the road",
    open_url: "https://share.here.com/r/station",
    place: { title: "Gate B", provider: "here", provider_id: "id", address: "12 River Road", lat: null, lng: null },
  } });
  const view = render(<TimelineActivityNode activity={activity} />);
  expect(screen.getByText("Gate B")).toBeVisible();
  expect(screen.getByText("12 River Road")).toBeVisible();
  expect(screen.getByText("Across the road")).toBeVisible();
  expect(screen.getByRole("link", { name: "Open directions to Gate B" })).toHaveAttribute("rel", "noreferrer");
  view.rerender(<TimelineActivityNode activity={{
    ...activity, location: { ...activity.location, location_mode: "MANUAL" },
  }} />);
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByText("12 River Road")).toBeNull();
  expect(screen.getByText("Gate B")).toBeVisible();
});

it("identifies the actual state and does not grant an assignee captain commands", () => {
  const activity = stop({ title: "Train", capabilities: { can_edit: false, can_delete: false, can_update_status: true } });
  render(<TimelineActivityNode activity={activity} onStatusChange={vi.fn()} />);
  const status = screen.getByRole("button", { name: "Change status" });
  expect(status).toHaveAccessibleDescription("Train Upcoming");
  expect(status).toHaveTextContent("Upcoming");
  fireEvent.keyDown(status, { key: "Enter", code: "Enter" });
  expect(screen.getByRole("menuitem", { name: "Start activity" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "Mark done" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Cancel activity" })).toBeNull();
});
