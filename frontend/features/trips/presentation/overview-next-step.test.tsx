import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { OverviewNextStep } from "./overview-next-step";
import { buildTimelineActivity, buildTimelineResponse, buildTimelineSection } from "./timeline-test-helpers";
import { buildExpenseDashboardResponse, buildTripSettlement } from "./expenses-test-helpers";
import { useExpensesData, useTimelineData } from "./trip-tab-data";

vi.mock("./trip-tab-data", () => ({ useTimelineData: vi.fn(), useExpensesData: vi.fn() }));

const now = new Date("2026-06-01T14:59:00Z");
const props = { tripId: "kyoto", canEdit: false, now };
const upcoming = buildTimelineActivity({ id: "train", title: "Train to Osaka", start_time: "08:30:00" });
const data = buildTimelineResponse({
  sections: [
    buildTimelineSection({ activities: [
      buildTimelineActivity({ status: "CANCELLED", start_time: "23:59:00" }),
      buildTimelineActivity({ title: "Night market", time_mode: "TIME_RANGE", start_time: "22:00:00", end_time: "23:59:00" }),
      buildTimelineActivity({ title: "Walk", time_mode: "FLEXIBLE", start_time: null }),
    ] }),
    buildTimelineSection({ section_date: "2026-06-02", activities: [
      buildTimelineActivity({ start_time: "11:00:00" }),
      buildTimelineActivity({ start_time: "07:30:00", status: "DONE" }),
      { ...upcoming, location: { ...upcoming.location, location_label: "Kyoto Station" } },
    ] }),
  ],
});
data.trip_timezone = "Asia/Tokyo";

const ready = { data, preview: false, loading: false, error: null, reload: vi.fn(), externalRevision: 0 };

describe("Overview next step", () => {
  it("follows trip-local time across a range end and midnight, then links to the earliest open stop", () => {
    vi.mocked(useTimelineData).mockReturnValue(ready);
    const ongoing = (instant: Date) => <OverviewNextStep {...props} status="ONGOING" now={instant} />;
    const { rerender } = render(ongoing(new Date("2026-06-01T14:58:00Z")));
    expect(screen.getByText("Night market")).toBeVisible();
    expect(screen.getByText(/Now .*22:00–23:59/)).toBeVisible();
    rerender(ongoing(now));
    expect(screen.getByText("Walk")).toBeVisible();
    rerender(ongoing(new Date("2026-06-01T15:00:00Z")));
    expect(screen.getByText("Train to Osaka")).toBeVisible();
    expect(screen.getByText("Kyoto Station")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open Timeline" }))
      .toHaveAttribute("href", "/trips/kyoto/timeline?activity=train");
  });

  it("never promotes a cached or failed read and distinguishes an empty itinerary", () => {
    const step = () => <OverviewNextStep {...props} status="ONGOING" />;
    vi.mocked(useTimelineData).mockReturnValue({ ...ready, preview: true, loading: true });
    const { rerender } = render(step());
    expect(screen.queryByText("Walk")).toBeNull();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/trips/kyoto/timeline");
    vi.mocked(useTimelineData).mockReturnValue({ ...ready, error: "Failed" });
    rerender(step());
    expect(screen.getByText(/Couldn’t load/)).toBeVisible();
    vi.mocked(useTimelineData).mockReturnValue({ ...ready, data: buildTimelineResponse() });
    rerender(step());
    expect(screen.getByText("No upcoming activities")).toBeVisible();
  });

  it("drops the activity on completion and keeps transfer and memory destinations without further reads", () => {
    vi.mocked(useExpensesData).mockReturnValue({ ...ready, data: buildExpenseDashboardResponse({
      settlement: buildTripSettlement(),
    }) });
    const read = vi.mocked(useTimelineData).mockReturnValue(ready);
    const { rerender } = render(<OverviewNextStep {...props} status="ONGOING" />);
    expect(screen.getByText("Walk")).toBeVisible();
    read.mockClear();
    rerender(<OverviewNextStep {...props} status="COMPLETED" />);
    expect(screen.queryByText("Walk")).toBeNull();
    expect(screen.getByRole("link", { name: "Open Memories" })).toHaveAttribute("href", "/trips/kyoto/memories");
    expect(screen.getByRole("link", { name: "Expense report" })).toHaveAttribute("href", "/trips/kyoto/expenses/report");
    expect(screen.getByText(/0 of 1 transfer received/)).toBeVisible();
    expect(screen.getByRole("link", { name: "View expenses" })).toHaveAttribute("href", "/trips/kyoto/expenses");
    rerender(<OverviewNextStep {...props} status="CANCELLED" />);
    expect(screen.getByRole("link", { name: "View itinerary" })).toHaveAttribute("href", "/trips/kyoto/timeline");
    expect(read).not.toHaveBeenCalled();
  });
});
