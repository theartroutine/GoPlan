import { act, fireEvent, render as renderUI, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildTimelineActivity,
  buildTimelineResponse,
  buildTimelineSection,
} from "@/features/trips/presentation/timeline-test-helpers";
import type { TimelineActivity } from "@/features/trips/domain/types";
import { TIMELINE_ACTIVITY_FOCUS_EVENT } from "@/features/trips/presentation/timeline-focus-events";

const tripsApiMock = vi.hoisted(() => ({
  bffCreateTimelineActivity: vi.fn(),
  bffCreateTimelineCustomType: vi.fn(),
  bffCreateTimelineSection: vi.fn(),
  bffDeleteTimelineActivity: vi.fn(),
  bffDeleteTimelineCustomType: vi.fn(),
  bffDeleteTimelineSection: vi.fn(),
  bffGetTimeline: vi.fn(),
  bffPatchTimelineActivity: vi.fn(),
  bffPatchTimelineCustomType: vi.fn(),
  bffPatchTimelineSection: vi.fn(),
  bffUpdateTimelineActivityStatus: vi.fn(),
}));

const navigationMock = vi.hoisted(() => ({
  currentSearchParams: "",
  replace: vi.fn(),
}));

function mockUseSearchParams(value: string) {
  navigationMock.currentSearchParams = value;
}

vi.mock("@/features/trips/infrastructure/trips-api", () => tripsApiMock);

vi.mock("@/features/trips/presentation/trip-context", () => ({
  useTripContext: () => ({ tripId: "trip-1" }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/trips/trip-1/timeline",
  useRouter: () => ({ replace: navigationMock.replace }),
  useSearchParams: () => new URLSearchParams(navigationMock.currentSearchParams),
}));

import { TimelineTab } from "@/features/trips/presentation/timeline-tab";
import { TripTabDataProvider } from "@/features/trips/presentation/trip-tab-data";

function render(ui: React.ReactElement) {
  return renderUI(ui, { wrapper: TripTabDataProvider });
}

describe("TimelineTab", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.useRealTimers();
    navigationMock.currentSearchParams = "";
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("updates today's marker without rereading other days on a tick or delete dialog toggle", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T01:59:00Z") });
    const tomorrow = buildTimelineActivity({ id: "tomorrow", title: "Museum" });
    const readPlace = vi.fn(() => "Gate B");
    Object.defineProperty(tomorrow, "meeting_point", { get: readPlace });
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(buildTimelineResponse({
      permissions: { can_edit_timeline: true, can_create_sections: true, can_manage_custom_types: true },
      sections: [
        buildTimelineSection({ activities: [buildTimelineActivity({
          title: "Breakfast", capabilities: { can_edit: true, can_delete: true, can_update_status: true },
        })] }),
        buildTimelineSection({ id: "sec_2", section_date: "2026-06-02", label: "Day 2", activities: [tomorrow] }),
      ],
    }));

    render(<TimelineTab />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText("Gate B")).toBeVisible();
    readPlace.mockClear();
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByRole("separator", { name: "Current time: 09:00" })).toBeVisible();
    expect(screen.getByText("Breakfast").closest("[data-current]")).toBeTruthy();
    expect(readPlace).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete Breakfast" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(readPlace).not.toHaveBeenCalled();
  });

  it("updates year labels even on non-current days when returning after local New Year", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-31T16:59:00Z") });
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(buildTimelineResponse({
      sections: [
        buildTimelineSection({ section_date: "2026-12-30" }),
        buildTimelineSection({ id: "sec_2", section_date: "2027-01-02", label: "Day 2" }),
      ],
    }));
    render(<TimelineTab />);
    await act(async () => { await Promise.resolve(); });
    const december = within(screen.getByRole("region", { name: "Day 1" }));
    const january = within(screen.getByRole("region", { name: "Day 2" }));
    expect(december.getByText("Wed, Dec 30")).toBeVisible();
    expect(january.getByText("Sat, Jan 2, 2027")).toBeVisible();

    vi.setSystemTime(new Date("2026-12-31T17:00:00Z"));
    fireEvent(document, new Event("visibilitychange"));
    expect(december.getByText("Wed, Dec 30, 2026")).toBeVisible();
    expect(january.getByText("Sat, Jan 2")).toBeVisible();
  });

  it("moves the overview clock to the next day at trip-local midnight", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T16:59:00Z") });
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(buildTimelineResponse({
      trip_timezone: "Asia/Ho_Chi_Minh",
      sections: [
        buildTimelineSection(),
        buildTimelineSection({ id: "sec_2", section_date: "2026-06-02", label: "Day 2" }),
      ],
    }));

    render(<TimelineTab />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole("separator", { name: "Current time: 23:59" }).closest("section")).toHaveAccessibleName("Day 1");

    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByRole("separator", { name: "Current time: 00:00" }).closest("section")).toHaveAccessibleName("Day 2");
    expect(screen.queryByText("Now · 23:59")).toBeNull();
    expect(tripsApiMock.bffGetTimeline).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["before the first day", "2026-05-31T05:00:00Z"],
    ["after the last day", "2026-06-03T05:00:00Z"],
  ])("shows no overview Now marker when today is %s", async (_case, now) => {
    vi.useFakeTimers({ now: new Date(now) });
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(buildTimelineResponse({
      trip_timezone: "Asia/Ho_Chi_Minh",
      sections: [
        buildTimelineSection(),
        buildTimelineSection({ id: "sec_2", section_date: "2026-06-02", label: "Day 2" }),
      ],
    }));

    render(<TimelineTab />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole("region", { name: "Day 2" })).toBeVisible();
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("allows only assigned status actions and removes them on a read-only refresh", async () => {
    mockUseSearchParams("day=sec_1");
    const assigned = buildTimelineActivity({
      assignee_scope: "EVERYONE",
      capabilities: { can_edit: false, can_delete: false, can_update_status: true },
    });
    tripsApiMock.bffGetTimeline
      .mockResolvedValueOnce(buildTimelineResponse({
        sections: [buildTimelineSection({ activities: [assigned] })],
      }))
      .mockResolvedValueOnce(buildTimelineResponse({
        sections: [buildTimelineSection({ activities: [buildTimelineActivity({ status: "IN_PROGRESS" })] })],
      }));

    render(<TimelineTab />);
    fireEvent.keyDown(await screen.findByRole("button", { name: "Change status" }), { key: "Enter" });
    expect(screen.queryByRole("menuitem", { name: "Mark done" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Start activity" }));

    expect(await screen.findByText("In progress")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change status" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Sample activity" })).toBeNull();
  });

  it("opens a new activity on the latest date after a status refresh moves the same day", async () => {
    const permissions = { can_edit_timeline: true, can_manage_custom_types: true, can_create_sections: true };
    const stop = buildTimelineActivity({
      capabilities: { can_edit: true, can_delete: true, can_update_status: true },
    });
    tripsApiMock.bffGetTimeline
      .mockResolvedValueOnce(buildTimelineResponse({
        permissions, sections: [buildTimelineSection({ activities: [stop] })],
      }))
      .mockResolvedValueOnce(buildTimelineResponse({
        permissions, sections: [buildTimelineSection({
          section_date: "2026-06-02", activities: [{ ...stop, status: "IN_PROGRESS" }],
        })],
      }));

    render(<TimelineTab />);
    fireEvent.keyDown(await screen.findByRole("button", { name: "Change status" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Start activity" }));
    expect(await screen.findByText("In progress")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Add activity to Day 1" }));
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/Tue, Jun 2, 2026/);
  });

  it("locks a pending day edit and keeps its draft for retry after a rejected write", async () => {
    mockUseSearchParams("day=sec_1");
    const permissions = { can_edit_timeline: true, can_manage_custom_types: true, can_create_sections: true };
    tripsApiMock.bffGetTimeline
      .mockResolvedValueOnce(buildTimelineResponse({ permissions, sections: [buildTimelineSection()] }))
      .mockResolvedValueOnce(buildTimelineResponse({
        permissions, sections: [buildTimelineSection({ label: "New label" })],
      }));
    const pending = Promise.withResolvers<void>();
    tripsApiMock.bffPatchTimelineSection.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(undefined);

    render(<TimelineTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Day 1" }));
    const input = screen.getByLabelText("Day name");
    fireEvent.change(input, { target: { value: "New label" } });
    fireEvent.click(screen.getByRole("button", { name: "Save day" }));
    expect(input).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty("disabled", true);

    await act(async () => pending.reject({ response: { data: { detail: "Retry this edit" } } }));
    expect(screen.getByRole("alert")).toHaveTextContent("Retry this edit");
    expect(screen.getByLabelText("Day name")).toHaveProperty("value", "New label");
    expect(tripsApiMock.bffGetTimeline).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Save day" }));
    expect(await screen.findByRole("button", { name: "Edit New label" })).toBeTruthy();
    expect(tripsApiMock.bffPatchTimelineSection).toHaveBeenLastCalledWith("trip-1", "sec_1", { label: "New label" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the loading skeleton while the request is in flight", () => {
    tripsApiMock.bffGetTimeline.mockReturnValue(new Promise(() => {}));
    render(<TimelineTab />);
    expect(screen.getByTestId("timeline-skeleton")).not.toBeNull();
  });

  it("shows the captain empty state only when there are no sections", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("Start building your timeline")).not.toBeNull();
  });

  it("shows the member empty state only when there are no sections", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(buildTimelineResponse({ sections: [] }));

    render(<TimelineTab />);

    expect(await screen.findByText("Timeline is not ready yet")).not.toBeNull();
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("shows full activity details in All days while respecting timeline and status permissions", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        sections: [
          buildTimelineSection({
            id: "day-1",
            label: "Day 1",
            activities: [
              buildTimelineActivity({
                id: "bus",
                title: "Bus to Da Lat",
                note: "Bring printed tickets",
                capabilities: { can_edit: true, can_delete: true, can_update_status: true },
              }),
            ],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("Day 1")).not.toBeNull();
    expect(screen.getByText("Bus to Da Lat")).toBeVisible();
    expect(screen.getByText("Bring printed tickets")).toBeVisible();
    expect(screen.getByRole("button", { name: "Change status" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Edit Bus to Da Lat" })).toBeNull();
    expect(screen.queryByText("Add activity")).toBeNull();

    const openDayLink = screen.getByRole("link", { name: "Open day: Day 1, Mon, Jun 1, 2026" });
    expect(openDayLink.getAttribute("href")).toBe("/trips/trip-1/timeline?day=day-1");
  });

  it("opens the editor for a specific day directly from the agenda", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "day-1",
            activities: [buildTimelineActivity({ title: "Breakfast" })],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("Day 1")).not.toBeNull();
    const options = screen.getByRole("button", { name: "Edit Day 1" });
    expect(options.closest("a")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add activity to Day 1" }));
    expect(await screen.findByRole("dialog", { name: "Add Activity" })).toBeVisible();
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/Mon, Jun 1, 2026/);
    expect(tripsApiMock.bffCreateTimelineActivity).not.toHaveBeenCalled();
  });

  it("renders overview day rows with No activities when sections exist but contain no activities", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "empty-day",
            label: "Preparation",
            activities: [],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("Preparation")).not.toBeNull();
    expect(screen.getByText("No activities yet.")).not.toBeNull();
    expect(screen.queryByText("Start building your timeline")).toBeNull();
  });

  it("shows permitted day edit and delete actions in overview", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "empty-day",
            label: "Preparation",
            section_date: "2026-05-31",
            is_in_trip_range: false,
            activities: [],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByRole("button", { name: "Edit Preparation" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Edit date for Preparation" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete Preparation" })).toBeVisible();
  });

  it("hides overview day delete when a day still has activities", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "day-1",
            label: "Day 1",
            activities: [buildTimelineActivity({ title: "Breakfast" })],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByRole("button", { name: "Edit Day 1" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Edit date for Day 1" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete Day 1" })).toBeNull();
  });

  it("shows overview day delete for empty in-range days", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "day-1",
            label: "Day 1",
            is_in_trip_range: true,
            is_label_custom: false,
            activities: [],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByRole("button", { name: "Edit Day 1" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Edit date for Day 1" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete Day 1" })).toBeVisible();
  });

  it("renders the overview-level now divider with the day label", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T03:30:00.000Z") });
    mockUseSearchParams("filter=mine");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        trip_timezone: "Asia/Ho_Chi_Minh",
        sections: [
          buildTimelineSection({
            id: "today",
            label: "Day 1",
            section_date: "2026-06-01",
            activities: [buildTimelineActivity({ title: "Breakfast" })],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole("separator", { name: "Current time: 10:30" }).closest("section")).toHaveAccessibleName("Day 1");
    expect(screen.getByRole("link", { name: /^Open day:/ })).toHaveAttribute("href", "/trips/trip-1/timeline?filter=mine&day=today");
  });

  it("places Now between stops, retaining the chronological order of completed and cancelled items", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T07:00:00Z") });
    const stop = (id: string, start: string, status: "DONE" | "UPCOMING" | "CANCELLED" = "UPCOMING") =>
      buildTimelineActivity({ id, title: id, start_time: start, status });
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(buildTimelineResponse({
      sections: [buildTimelineSection({ activities: [
        stop("Dinner", "18:00"), stop("Bus", "15:00", "CANCELLED"),
        stop("Breakfast", "08:30"), stop("Museum", "16:00", "DONE"),
      ] })],
    }));
    render(<TimelineTab />);
    await act(async () => { await Promise.resolve(); });
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    ["Breakfast", "Now · 14:00", "Bus", "Museum", "Dinner"].forEach((text, i) => {
      expect(rows[i]).toHaveTextContent(text);
    });
    expect(rows[4]).toHaveAttribute("id", "timeline-activity-Dinner");
  });

  it("renders day detail when the day query references a valid section", async () => {
    mockUseSearchParams("day=day-1");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        sections: [
          buildTimelineSection({
            id: "day-1",
            label: "Day 1",
            activities: [buildTimelineActivity({ title: "Bus to Da Lat", note: "Bring printed tickets" })],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("Bus to Da Lat")).not.toBeNull();
    expect(screen.getByText("Bring printed tickets")).not.toBeNull();
    expect(screen.getByRole("link", { name: "All days" })).not.toBeNull();
  });

  it("opens and highlights the containing day when activity query references an activity", async () => {
    mockUseSearchParams("activity=target-activity");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        sections: [
          buildTimelineSection({
            id: "day-1",
            label: "Day 1",
            activities: [buildTimelineActivity({ id: "other-activity", title: "Breakfast" })],
          }),
          buildTimelineSection({
            id: "day-2",
            label: "Day 2",
            activities: [
              buildTimelineActivity({
                id: "target-activity",
                title: "Board train",
                note: "Platform 3",
              }),
            ],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("Board train")).not.toBeNull();
    expect(screen.getByText("Platform 3")).not.toBeNull();
    expect(screen.getByRole("link", { name: "All days" })).not.toBeNull();
    expect(screen.getByText("Board train").closest("[data-highlighted='true']")).not.toBeNull();
    expect(screen.queryByText("Breakfast")).toBeNull();
    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenCalledWith(
        "/trips/trip-1/timeline?day=day-2&activity=target-activity",
        { scroll: false },
      );
    });
  });

  it("smooth-scrolls again when the same activity receives a repeated focus event", async () => {
    mockUseSearchParams("day=day-2&activity=target-activity");
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const originalRequestAnimationFrame = window.requestAnimationFrame;
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    window.requestAnimationFrame = (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    };

    try {
      tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
        buildTimelineResponse({
          sections: [
            buildTimelineSection({
              id: "day-2",
              label: "Day 2",
              activities: [
                buildTimelineActivity({
                  id: "target-activity",
                  title: "Board train",
                }),
              ],
            }),
          ],
        }),
      );

      render(<TimelineTab />);

      expect(await screen.findByText("Board train")).not.toBeNull();
      await waitFor(() => {
        expect(scrollIntoView).toHaveBeenCalledWith({
          behavior: "smooth",
          block: "center",
        });
      });

      scrollIntoView.mockClear();
      window.dispatchEvent(
        new CustomEvent(TIMELINE_ACTIVITY_FOCUS_EVENT, {
          detail: { tripId: "trip-1", activityId: "target-activity" },
        }),
      );

      await waitFor(() => {
        expect(scrollIntoView).toHaveBeenCalledWith({
          behavior: "smooth",
          block: "center",
        });
      });
    } finally {
      if (originalScrollIntoView) {
        Object.defineProperty(Element.prototype, "scrollIntoView", {
          configurable: true,
          value: originalScrollIntoView,
        });
      } else {
        delete (Element.prototype as { scrollIntoView?: Element["scrollIntoView"] }).scrollIntoView;
      }
      window.requestAnimationFrame = originalRequestAnimationFrame;
    }
  });

  it("renders previous and next day navigation links in day detail", async () => {
    mockUseSearchParams("day=middle&filter=mine");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        sections: [
          buildTimelineSection({ id: "previous", label: "Day 0", section_date: "2026-05-31" }),
          buildTimelineSection({ id: "middle", label: "Day 1", section_date: "2026-06-01" }),
          buildTimelineSection({ id: "next", label: "Day 2", section_date: "2026-06-02" }),
        ],
      }),
    );

    render(<TimelineTab />);

    const previousLink = await screen.findByRole("link", { name: /^Open day: Day 0,/ });
    const nextLink = screen.getByRole("link", { name: /^Open day: Day 2,/ });

    expect(previousLink.getAttribute("href")).toBe(
      "/trips/trip-1/timeline?day=previous&filter=mine",
    );
    expect(nextLink.getAttribute("href")).toBe(
      "/trips/trip-1/timeline?day=next&filter=mine",
    );
  });

  it("uses day navigation as the action row in day detail", async () => {
    mockUseSearchParams("day=day-1");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({ id: "day-1", label: "Day 1", section_date: "2026-06-01" }),
          buildTimelineSection({ id: "day-2", label: "Day 2", section_date: "2026-06-02" }),
        ],
      }),
    );

    render(<TimelineTab />);

    const backLink = await screen.findByRole("link", { name: "All days" });
    const nextLink = screen.getByRole("link", { name: /^Open day: Day 2,/ });

    expect(backLink.getAttribute("href")).toBe("/trips/trip-1/timeline");
    expect(nextLink.getAttribute("href")).toBe("/trips/trip-1/timeline?day=day-2");
    expect(screen.getByRole("button", { name: "Add day" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Manage types" })).toBeNull();
  });

  it("normalizes a legacy section query to day via router.replace", async () => {
    mockUseSearchParams("section=day-1&openSections=day-1&filter=mine");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        sections: [buildTimelineSection({ id: "day-1", label: "Day 1" })],
      }),
    );

    render(<TimelineTab />);

    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenCalledWith(
        "/trips/trip-1/timeline?filter=mine&day=day-1",
        { scroll: false },
      );
    });
  });

  it("falls back to overview and replaces the URL when day query is invalid", async () => {
    mockUseSearchParams("day=missing&filter=mine&openSections=day-1");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        sections: [
          buildTimelineSection({
            id: "day-1",
            label: "Day 1",
            activities: [buildTimelineActivity({ title: "Breakfast" })],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("Day 1")).not.toBeNull();
    expect(screen.getByText("Breakfast")).toBeVisible();
    expect(screen.getByRole("link", { name: "All days" })).toHaveAttribute("aria-current", "page");
    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenCalledWith(
        "/trips/trip-1/timeline?filter=mine",
        { scroll: false },
      );
    });
  });

  it("renders all day detail activities without Show N more", async () => {
    mockUseSearchParams("day=day-1");
    const activities = Array.from({ length: 7 }, (_, index) =>
      buildTimelineActivity({
        id: `activity-${index + 1}`,
        title: `Activity ${index + 1}`,
        start_time: `${String(8 + index).padStart(2, "0")}:00:00`,
        position: index,
      }),
    );
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        sections: [buildTimelineSection({ id: "day-1", activities })],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("Activity 7")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
  });

  it("shows activity-level Now in today's day detail without the overview divider label", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T03:30:00.000Z") });
    mockUseSearchParams("day=today");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        trip_timezone: "Asia/Ho_Chi_Minh",
        sections: [
          buildTimelineSection({
            id: "today",
            label: "Day 1",
            section_date: "2026-06-01",
            activities: [
              buildTimelineActivity({
                id: "breakfast",
                title: "Breakfast",
                time_mode: "AT_TIME",
                start_time: "08:00:00",
                position: 0,
              }),
              buildTimelineActivity({
                id: "museum",
                title: "Museum",
                time_mode: "TIME_RANGE",
                start_time: "10:00:00",
                end_time: "12:00:00",
                position: 1,
              }),
            ],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole("separator", { name: "Current time: 10:30" })).not.toBeNull();
    expect(screen.getByText("Now · 10:30")).not.toBeNull();
    expect(screen.queryByText("Now · Day 1 · 10:30")).toBeNull();
    expect(screen.getByText("Museum").closest("[data-current='true']")).toBeTruthy();
  });

  it("scrolls to the activity-level Now marker when opened from the overview Now link", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T03:30:00.000Z") });
    mockUseSearchParams("day=today&now=1");
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const originalRequestAnimationFrame = window.requestAnimationFrame;
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    window.requestAnimationFrame = (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    };

    try {
      tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
        buildTimelineResponse({
          trip_timezone: "Asia/Ho_Chi_Minh",
          sections: [
            buildTimelineSection({
              id: "today",
              label: "Day 1",
              section_date: "2026-06-01",
              activities: [
                buildTimelineActivity({
                  id: "breakfast",
                  title: "Breakfast",
                  time_mode: "AT_TIME",
                  start_time: "08:00:00",
                  position: 0,
                }),
                buildTimelineActivity({
                  id: "museum",
                  title: "Museum",
                  time_mode: "TIME_RANGE",
                  start_time: "10:00:00",
                  end_time: "12:00:00",
                  position: 1,
                }),
              ],
            }),
          ],
        }),
      );

      render(<TimelineTab />);

      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByRole("separator", { name: "Current time: 10:30" })).not.toBeNull();
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "center",
      });
    } finally {
      if (originalScrollIntoView) {
        Object.defineProperty(Element.prototype, "scrollIntoView", {
          configurable: true,
          value: originalScrollIntoView,
        });
      } else {
        delete (Element.prototype as { scrollIntoView?: Element["scrollIntoView"] }).scrollIntoView;
      }
      window.requestAnimationFrame = originalRequestAnimationFrame;
    }
  });

  it("preserves unrelated query params when linking back to timeline", async () => {
    mockUseSearchParams("day=day-1&filter=mine");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        sections: [buildTimelineSection({ id: "day-1", activities: [buildTimelineActivity()] })],
      }),
    );

    render(<TimelineTab />);

    const backLink = await screen.findByRole("link", { name: "All days" });
    expect(backLink.getAttribute("href")).toBe("/trips/trip-1/timeline?filter=mine");
    expect(backLink).not.toHaveAttribute("data-variant");
  });

  it("opens the existing Add Activity modal from day detail", async () => {
    mockUseSearchParams("day=day-1");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [buildTimelineSection({ id: "day-1", label: "Day 1" })],
      }),
    );

    render(<TimelineTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Add activity to Day 1" }));

    expect(screen.getByRole("heading", { name: "Add Activity" })).not.toBeNull();
  });

  it("opens the existing Edit Activity modal from day detail with initial values", async () => {
    mockUseSearchParams("day=day-1");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "day-1",
            label: "Day 1",
            activities: [
              buildTimelineActivity({
                id: "activity-1",
                title: "Breakfast at market",
                capabilities: { can_edit: true, can_delete: false, can_update_status: false },
              }),
            ],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    fireEvent.click(await screen.findByRole("button", { name: "Edit Breakfast at market" }));

    expect(screen.getByRole("heading", { name: "Edit Activity" })).not.toBeNull();
    expect(screen.getByLabelText("Title *")).toHaveProperty("value", "Breakfast at market");
  });

  it("opens the activity delete dialog from day detail", async () => {
    mockUseSearchParams("day=day-1");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "day-1",
            label: "Day 1",
            activities: [
              buildTimelineActivity({
                id: "activity-1",
                title: "Breakfast",
                capabilities: { can_edit: true, can_delete: true, can_update_status: true },
              }),
            ],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete Breakfast" }));

    expect(await screen.findByText("Delete activity?")).not.toBeNull();
    expect(screen.getByText('This will permanently delete "Breakfast".')).not.toBeNull();
  });

  it("shows permitted day edit and delete actions in day detail", async () => {
    mockUseSearchParams("day=empty-day");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "empty-day",
            label: "Preparation",
            section_date: "2026-05-31",
            is_in_trip_range: false,
            activities: [],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByRole("button", { name: "Edit Preparation" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Delete Preparation" })).not.toBeNull();
  });

  it("opens the day form with the shared date picker entry point", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [],
      }),
    );

    render(<TimelineTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Add day" }));

    expect(screen.getByRole("heading", { name: "Add Day" })).not.toBeNull();
    expect(screen.getByText("Choose a date. A day name is optional.")).not.toBeNull();
    expect(screen.getByText("Date *")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Pick a date" })).not.toBeNull();
  });

  it("disables dates that already have timeline days in the day picker", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "day-1",
            label: "Day 1",
            section_date: "2026-04-28",
          }),
        ],
      }),
    );

    render(<TimelineTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Add day" }));
    vi.useFakeTimers({ now: new Date("2026-04-10T00:00:00.000Z") });
    fireEvent.click(screen.getByRole("button", { name: "Pick a date" }));
    vi.useRealTimers();

    const usedDateButton = screen.getByText("28").closest("button");
    expect(usedDateButton?.disabled).toBe(true);
  });

  it("shows the date field when editing an in-range day", async () => {
    mockUseSearchParams("day=in-range-day");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "in-range-day",
            label: "Day 1",
            section_date: "2026-06-01",
            is_in_trip_range: true,
            activities: [],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    fireEvent.click(await screen.findByRole("button", { name: "Edit Day 1" }));
    expect(screen.getByRole("textbox", { name: "Day name" })).toHaveFocus();

    expect(screen.getByText("Date *")).not.toBeNull();
    expect(screen.getByRole("button", { name: /Selected June 1st, 2026/i })).not.toBeNull();
  });

  it("manages types inside the activity draft and confirms deletion without submitting it", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(buildTimelineResponse({
      permissions: { can_edit_timeline: true, can_manage_custom_types: true, can_create_sections: true },
      sections: [buildTimelineSection()],
      custom_types: [{ id: "coffee", name: "Coffee", normalized_name: "coffee", color_token: "amber",
        icon_key: "cup", is_active: true }],
    }));
    render(<TimelineTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Add activity to Day 1" }));
    fireEvent.change(screen.getByLabelText("Title *"), { target: { value: "Keep this draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Type *" }));
    fireEvent.click(await screen.findByRole("button", { name: "Options for Coffee" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alertdialog", { name: "Delete custom type?" })).toBeVisible();
    expect(tripsApiMock.bffDeleteTimelineCustomType).not.toHaveBeenCalled();
    expect(tripsApiMock.bffCreateTimelineActivity).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Keep this draft")).toBeInTheDocument();
  });

  it("retains the activity draft after closing the type picker with Escape", async () => {
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(buildTimelineResponse({
      permissions: { can_edit_timeline: true, can_manage_custom_types: true, can_create_sections: true },
      sections: [buildTimelineSection()],
    }));
    render(<TimelineTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Add activity to Day 1" }));
    fireEvent.change(screen.getByLabelText("Title *"), { target: { value: "Coffee" } });
    fireEvent.click(screen.getByRole("button", { name: "Type *" }));
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "Search types" }), { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await screen.findByDisplayValue("Coffee")).toBeVisible();
    fireEvent.keyDown(screen.getByLabelText("Title *"), { key: "Escape" });
    expect(await screen.findByText("Discard changes?")).toBeVisible();
  });

  it("uses section id query state when same-date sections exist", async () => {
    mockUseSearchParams("day=extra-1");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        sections: [
          buildTimelineSection({
            id: "system-1",
            section_date: "2026-06-01",
            label: "Day 1",
            is_in_trip_range: true,
            activities: [buildTimelineActivity({ id: "system-act", title: "Trip day activity" })],
          }),
          buildTimelineSection({
            id: "extra-1",
            section_date: "2026-06-01",
            label: "Preparation",
            position: 1,
            is_in_trip_range: false,
            activities: [buildTimelineActivity({ id: "extra-act", title: "Preparation activity" })],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("Preparation")).not.toBeNull();
    expect(screen.getByText("Preparation activity")).not.toBeNull();
    expect(screen.queryByText("Trip day activity")).toBeNull();
  });

  it("groups day detail activities by all-day timeline and flexible", async () => {
    mockUseSearchParams("day=sec-1");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        sections: [
          buildTimelineSection({
            id: "sec-1",
            activities: [
              buildTimelineActivity({ id: "all-day", title: "Beach day", time_mode: "ALL_DAY", start_time: null }),
              buildTimelineActivity({ id: "timed", title: "Breakfast", time_mode: "AT_TIME", start_time: "08:00:00" }),
              buildTimelineActivity({ id: "flex", title: "Buy souvenirs", time_mode: "FLEXIBLE", start_time: null }),
            ],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("All-day")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Scheduled" })).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Flexible" })).not.toBeNull();
    expect(screen.getByText("Beach day")).not.toBeNull();
    expect(screen.getByText("Breakfast")).not.toBeNull();
    expect(screen.getByText("Buy souvenirs")).not.toBeNull();
  });

  it("does not render a map action for manual locations even if stale open_url data exists", async () => {
    mockUseSearchParams("day=sec-1");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        sections: [
          buildTimelineSection({
            id: "sec-1",
            activities: [
              buildTimelineActivity({
                id: "manual-location",
                title: "Meet at Gate B",
                location: {
                  location_mode: "MANUAL",
                  location_label: "Gate B Bus Station",
                  location_note: "",
                  open_url: "https://share.here.com/r/Gate%20B%20Bus%20Station",
                  place: null,
                },
              }),
            ],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("Meet at Gate B")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Open map" })).toBeNull();
  });

  it("updates activity status from day detail", async () => {
    mockUseSearchParams("day=sec-1");
    tripsApiMock.bffUpdateTimelineActivityStatus.mockResolvedValueOnce(undefined);
    tripsApiMock.bffGetTimeline
      .mockResolvedValueOnce(
        buildTimelineResponse({
          sections: [
            buildTimelineSection({
              id: "sec-1",
              activities: [
                buildTimelineActivity({
                  id: "activity-1",
                  title: "Breakfast",
                  capabilities: { can_edit: true, can_delete: true, can_update_status: true },
                }),
              ],
            }),
          ],
        }),
      )
      .mockResolvedValueOnce(
        buildTimelineResponse({
          sections: [
            buildTimelineSection({
              id: "sec-1",
              activities: [
                buildTimelineActivity({
                  id: "activity-1",
                  title: "Breakfast",
                  status: "IN_PROGRESS",
                  capabilities: { can_edit: true, can_delete: true, can_update_status: true },
                }),
              ],
            }),
          ],
        }),
      );

    render(<TimelineTab />);

    fireEvent.keyDown(await screen.findByRole("button", { name: "Change status" }), {
      key: "Enter",
      code: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Start activity" }));

    await waitFor(() => {
      expect(tripsApiMock.bffUpdateTimelineActivityStatus).toHaveBeenCalledWith(
        "trip-1",
        "activity-1",
        { status: "IN_PROGRESS" },
      );
    });
  });

  it("hides day delete while the section still has activities", async () => {
    mockUseSearchParams("day=extra-1");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "extra-1",
            label: "Recovery",
            section_date: "2026-06-03",
            is_in_trip_range: false,
            activities: [buildTimelineActivity({ title: "Checkout" })],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    expect(await screen.findByText("Recovery")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Delete Recovery" })).toBeNull();
  });

  it("confirms deleting an empty in-range day without promising activity deletion", async () => {
    mockUseSearchParams("day=day-1");
    tripsApiMock.bffGetTimeline.mockResolvedValueOnce(
      buildTimelineResponse({
        permissions: {
          can_edit_timeline: true,
          can_manage_custom_types: true,
          can_create_sections: true,
        },
        sections: [
          buildTimelineSection({
            id: "day-1",
            label: "Day 1",
            section_date: "2026-06-01",
            is_in_trip_range: true,
            activities: [],
          }),
        ],
      }),
    );

    render(<TimelineTab />);

    fireEvent.click(await screen.findByRole("button", { name: "Delete Day 1" }));

    expect(await screen.findByText("Delete day?")).not.toBeNull();
    expect(screen.getByText('This will permanently delete "Day 1".')).not.toBeNull();
    expect(screen.queryByText('This will permanently delete "Day 1" and its activities.')).toBeNull();
  });

  describe("write errors", () => {
    const permissions = { can_edit_timeline: true, can_manage_custom_types: true, can_create_sections: true };
    const activity = buildTimelineActivity({
      id: "activity-1", title: "Breakfast", external_link: "https://example.org/menu",
      capabilities: { can_edit: true, can_delete: false, can_update_status: false },
    });

    function renderEditableDay(activities: TimelineActivity[] = []) {
      mockUseSearchParams("day=day-1");
      tripsApiMock.bffGetTimeline.mockResolvedValue(buildTimelineResponse({
        permissions, sections: [buildTimelineSection({ id: "day-1", label: "Day 1", activities })],
      }));
      render(<TimelineTab />);
    }

    async function draftNewActivity(link: string) {
      fireEvent.click(await screen.findByRole("button", { name: "Add activity to Day 1" }));
      const dialog = within(screen.getByRole("dialog"));
      fireEvent.change(dialog.getByLabelText("Title *"), { target: { value: "Museum" } });
      fireEvent.change(dialog.getByLabelText("Start time *"), { target: { value: "10:00" } });
      fireEvent.change(dialog.getByLabelText("External link"), { target: { value: link } });
      fireEvent.click(dialog.getByRole("button", { name: "Add activity" }));
      return dialog;
    }

    async function editActivityLink(link: string) {
      fireEvent.click(await screen.findByRole("button", { name: "Edit Breakfast" }));
      const dialog = within(screen.getByRole("dialog"));
      fireEvent.change(dialog.getByLabelText("External link"), { target: { value: link } });
      fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
      return dialog;
    }

    it("names the rejected field and keeps the new activity draft for a corrected retry", async () => {
      tripsApiMock.bffCreateTimelineActivity
        .mockRejectedValueOnce({ response: { status: 400, data: { external_link: ["Enter a valid URL."] } } })
        .mockResolvedValueOnce(undefined);
      renderEditableDay();

      const dialog = await draftNewActivity("example.org");

      expect(await dialog.findByRole("alert")).toHaveTextContent("External link: Enter a valid URL.");
      expect(dialog.getByLabelText("Title *")).toHaveProperty("value", "Museum");
      expect(dialog.getByLabelText("External link")).toHaveProperty("value", "example.org");

      fireEvent.change(dialog.getByLabelText("External link"), { target: { value: "http://example.org" } });
      fireEvent.click(dialog.getByRole("button", { name: "Add activity" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(tripsApiMock.bffCreateTimelineActivity).toHaveBeenLastCalledWith(
        "trip-1", "day-1", expect.objectContaining({ external_link: "http://example.org" }), expect.any(String),
      );
    });

    it("names the rejected field when editing an activity and sends an https link unchanged", async () => {
      tripsApiMock.bffPatchTimelineActivity
        .mockRejectedValueOnce({ response: { status: 400, data: { external_link: ["Enter a valid URL."] } } })
        .mockResolvedValueOnce(undefined);
      renderEditableDay([activity]);

      const dialog = await editActivityLink("example.org");

      expect(await dialog.findByRole("alert")).toHaveTextContent("External link: Enter a valid URL.");
      expect(dialog.getByLabelText("External link")).toHaveProperty("value", "example.org");

      fireEvent.change(dialog.getByLabelText("External link"), { target: { value: "https://example.org" } });
      fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(tripsApiMock.bffPatchTimelineActivity).toHaveBeenLastCalledWith(
        "trip-1", "activity-1", expect.objectContaining({ external_link: "https://example.org" }),
      );
    });

    it.each([
      ["a detail message", { detail: "You no longer have access to this trip." }, "You no longer have access to this trip."],
      ["a non-field error", { non_field_errors: ["End time must be after start time."] }, "End time must be after start time."],
      ["a network failure", undefined, "Failed to update activity."],
    ])("shows %s when an activity edit fails", async (_case, data, message) => {
      tripsApiMock.bffPatchTimelineActivity.mockRejectedValueOnce(
        data ? { response: { status: 400, data } } : new Error("Network Error"),
      );
      renderEditableDay([activity]);

      const dialog = await editActivityLink("https://example.org/menu");

      expect(await dialog.findByRole("alert")).toHaveTextContent(message);
      expect(dialog.getByLabelText("Title *")).toHaveProperty("value", "Breakfast");
    });

    it("shows the create fallback when a new activity loses its connection", async () => {
      tripsApiMock.bffCreateTimelineActivity.mockRejectedValueOnce(new Error("Network Error"));
      renderEditableDay();

      const dialog = await draftNewActivity("https://example.org");

      expect(await dialog.findByRole("alert")).toHaveTextContent("Failed to create activity.");
      expect(dialog.getByLabelText("External link")).toHaveProperty("value", "https://example.org");
    });

    it("names the rejected day field and keeps the day draft", async () => {
      tripsApiMock.bffPatchTimelineSection.mockRejectedValueOnce({
        response: { status: 400, data: { label: ["Ensure this field has no more than 120 characters."] } },
      });
      renderEditableDay();

      fireEvent.click(await screen.findByRole("button", { name: "Edit Day 1" }));
      fireEvent.change(screen.getByLabelText("Day name"), { target: { value: "Long name" } });
      fireEvent.click(screen.getByRole("button", { name: "Save day" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Day name: Ensure this field has no more than 120 characters.",
      );
      expect(screen.getByLabelText("Day name")).toHaveProperty("value", "Long name");
    });
  });
});
