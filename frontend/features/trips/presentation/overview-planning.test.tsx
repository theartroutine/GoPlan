import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { bffCreateTimelineActivity, bffCreateTimelineSection } from "@/features/trips/infrastructure/trips-api";
import { OverviewNextStep } from "./overview-next-step";
import { buildTimelineActivity, buildTimelineResponse, buildTimelineSection } from "./timeline-test-helpers";
import { useTimelineData } from "./trip-tab-data";

const trip = { start_date: "2026-12-18", end_date: "2026-12-20" };
vi.mock("./trip-context", () => ({ useTripContext: () => ({ tripId: "dalat", data: { trip, members: [] } }) }));
vi.mock(import("./trip-tab-data"), async (original) => ({ ...await original(), useTimelineData: vi.fn() }));
vi.mock("@/features/trips/infrastructure/trips-api", () => ({
  bffCreateTimelineActivity: vi.fn(),
  bffCreateTimelineSection: vi.fn(),
}));

const captain = <OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit />;
async function openForm(button: string, title: string) {
  fireEvent.click(screen.getByRole("button", { name: button }));
  // The first opening imports the Timeline forms and date picker.
  return within(await screen.findByRole("dialog", { name: title }, { timeout: 3000 }));
}

const ready = {
  loading: false, preview: false, error: null, externalRevision: 0, reload: vi.fn(),
  data: buildTimelineResponse({
    permissions: { can_edit_timeline: true, can_create_sections: true, can_manage_custom_types: false },
  }),
};
const stop = buildTimelineActivity({ time_mode: "FLEXIBLE", start_time: null });
const first = buildTimelineSection({ section_date: "2026-12-18", activities: [stop] });
const second = buildTimelineSection({ id: "sat", section_date: "2026-12-19", activities: [stop] });
const last = buildTimelineSection({
  id: "sun", section_date: "2026-12-20", activities: [buildTimelineActivity({ status: "CANCELLED" })],
});

beforeEach(() => {
  vi.clearAllMocks();
  trip.end_date = "2026-12-20";
  vi.mocked(useTimelineData).mockReturnValue(ready);
});

it("uses calendar order, counts flexible stops and links the captain to the first free day", () => {
  vi.mocked(useTimelineData).mockReturnValue({
    ...ready,
    data: { ...ready.data, sections: [last, second, first,
      buildTimelineSection({ section_date: "2026-12-21", activities: [stop] })] },
  });
  const { rerender } = render(captain);
  expect(screen.getByText("2 of 3 days planned")).toBeVisible();
  expect(screen.getByRole("heading")).toHaveTextContent("Sunday, Dec 20 is open");
  expect(screen.getByRole("link", { name: "Open Timeline" })).toHaveAttribute("href", "/trips/dalat/timeline?day=sun");
  expect(screen.getByRole("button", { name: "Add activity" })).toBeVisible();
  rerender(<OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit={false} />);
  expect(screen.queryByText(/Add activity/)).toBeNull();
  expect(screen.getByRole("link", { name: "Open Timeline" })).toHaveAttribute("href", "/trips/dalat/timeline");
  expect(screen.getByRole("link", { name: /Sat, Dec 19 1 stop/ })).toHaveAttribute("href", "/trips/dalat/timeline?day=sat");
});

it("never invents links for absent days or offers actions without timeline permissions", () => {
  const { rerender } = render(captain);
  expect(screen.getByRole("button", { name: "Add day" })).toBeVisible();
  expect(screen.getByRole("link")).toHaveAttribute("href", "/trips/dalat/timeline");
  vi.mocked(useTimelineData).mockReturnValue({ ...ready, data: buildTimelineResponse({ sections: [last, first] }) });
  rerender(<OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit />);
  expect(screen.getByRole("heading")).toHaveTextContent("Saturday, Dec 19 is open");
  expect(screen.queryByText(/Add day/)).toBeNull();
  expect(screen.queryByRole("link", { name: /Dec 19/ })).toBeNull();
});

it("adds the selected trip date with its suggested name when no custom name is entered", async () => {
  render(captain);
  const dialog = await openForm("Plan December 19, 2026", "Add Day");
  expect(dialog.getByRole("textbox", { name: "Day name" })).toHaveAttribute("placeholder", "Day 2");
  fireEvent.click(dialog.getByRole("button", { name: "Add day" }));
  expect(bffCreateTimelineSection).toHaveBeenCalledWith("dalat", { section_date: "2026-12-19", label: "Day 2" });
  await waitFor(() => expect(ready.reload).toHaveBeenCalledOnce());
});

it("prefills the missing date and keeps the label through a failed refresh until explicit submission", async () => {
  const current = { ...ready, data: { ...ready.data, sections: [first, second] } };
  const read = vi.mocked(useTimelineData).mockReturnValue(current);
  const { rerender } = render(captain);
  const dialog = await openForm("Add day", "Add Day");
  expect(dialog.getByRole("button", { name: /Selected December 20th, 2026/ })).toBeVisible();
  fireEvent.change(dialog.getByRole("textbox", { name: "Day name" }), { target: { value: "Market" } });
  read.mockReturnValue({ ...current, loading: true });
  rerender(<OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit />);
  expect(dialog.getByRole("textbox", { name: "Day name" })).toHaveValue("Market");
  read.mockReturnValue({ ...current, error: "Failed to load timeline." });
  rerender(<OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit />);
  expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
  expect(dialog.queryByText("Saving…")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  read.mockReturnValue(current);
  rerender(<OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit />);
  expect(dialog.getByRole("textbox", { name: "Day name" })).toHaveValue("Market");
  expect(bffCreateTimelineSection).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Add day" }));
  expect(bffCreateTimelineSection).toHaveBeenCalledWith("dalat", { section_date: "2026-12-20", label: "Market" });
  await waitFor(() => expect(ready.reload).toHaveBeenCalledTimes(2));
});

it("opens any free date and keeps the draft if another captain session starts the trip", async () => {
  const { rerender } = render(captain);
  const dialog = await openForm("Plan December 19, 2026", "Add Day");
  expect(dialog.getByRole("button", { name: /Selected December 19th, 2026/ })).toBeVisible();
  fireEvent.change(dialog.getByRole("textbox", { name: "Day name" }), { target: { value: "Market" } });
  rerender(<OverviewNextStep status="ONGOING" now={new Date()} tripId="dalat" canEdit />);
  expect(dialog.getByRole("textbox", { name: "Day name" })).toHaveValue("Market");
  expect(bffCreateTimelineSection).not.toHaveBeenCalled();
});

it("rechecks permission to create a day if it changes during editing", async () => {
  const { rerender } = render(captain);
  const dialog = await openForm("Add day", "Add Day");
  fireEvent.change(dialog.getByRole("textbox", { name: "Day name" }), { target: { value: "Market" } });
  vi.mocked(useTimelineData).mockReturnValue({
    ...ready,
    data: { ...ready.data, permissions: { ...ready.data.permissions, can_create_sections: false } },
  });
  rerender(<OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit />);
  fireEvent.click(dialog.getByRole("button", { name: "Add day" }));
  expect(dialog.getByText(/can no longer add a day/)).toBeVisible();
  expect(bffCreateTimelineSection).not.toHaveBeenCalled();
});

it.each([false, true])("targets the original free date when adding a stop (day moved: %s)", async (moved) => {
  const current = { ...ready, data: { ...ready.data, sections: [first, second, last] } };
  const read = vi.mocked(useTimelineData).mockReturnValue(current);
  const { rerender } = render(captain);
  const dialog = await openForm("Add activity", "Add Activity");
  fireEvent.change(dialog.getByLabelText("Title *"), { target: { value: "Picnic" } });
  fireEvent.change(dialog.getByLabelText("Start time *"), { target: { value: "12:00" } });
  expect(bffCreateTimelineActivity).not.toHaveBeenCalled();
  if (moved) {
    read.mockReturnValue({ ...ready, data: { ...ready.data, sections: [{ ...last, section_date: "2026-12-19" }] } });
    rerender(<OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit />);
  }
  fireEvent.click(dialog.getByRole("button", { name: "Add activity" }));
  if (moved) {
    expect(bffCreateTimelineActivity).not.toHaveBeenCalled();
    expect(dialog.getByText(/This day changed/)).toBeVisible();
    expect(dialog.getByLabelText("Title *")).toHaveValue("Picnic");
  } else {
    expect(bffCreateTimelineActivity).toHaveBeenCalledWith("dalat", "sun", expect.objectContaining({ title: "Picnic" }), expect.any(String));
    await waitFor(() => expect(ready.reload).toHaveBeenCalledOnce());
  }
});

it("handles a fully planned stay and pages long trips without rendering every date", () => {
  trip.end_date = "2026-12-19";
  vi.mocked(useTimelineData).mockReturnValue({ ...ready, data: buildTimelineResponse({ sections: [first, second] }) });
  const { rerender } = render(captain);
  expect(screen.getByRole("heading")).toHaveTextContent("Every day has a plan");
  trip.end_date = "2036-12-31";
  rerender(<OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit />);
  const strip = within(screen.getByRole("list", { name: "Daily itinerary" }));
  expect(strip.getAllByRole("listitem")).toHaveLength(6);
  fireEvent.click(screen.getByRole("button", { name: "Next dates" }));
  expect(strip.getByText("Thu, Dec 24")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Previous dates" }));
  expect(strip.getByText("Fri, Dec 18")).toBeVisible();
});

it("returns to the same dates and focus after a successful background check", () => {
  trip.end_date = "2027-01-04";
  const { rerender } = render(captain);
  fireEvent.click(screen.getByRole("button", { name: "Next dates" }));
  screen.getByRole("button", { name: "Previous dates" }).focus();
  vi.mocked(useTimelineData).mockReturnValue({ ...ready, loading: true });
  rerender(<OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit />);
  expect(screen.queryByRole("list")).toBeNull();
  vi.mocked(useTimelineData).mockReturnValue(ready);
  rerender(captain);
  expect(screen.getByText("Thu, Dec 24")).toBeVisible();
  expect(screen.getByRole("button", { name: "Previous dates" })).toHaveFocus();
});

it("withholds coverage and day actions during preview, refresh and failure, with a retry", () => {
  const cached = { ...ready, data: { ...ready.data, sections: [first] } };
  const read = vi.mocked(useTimelineData).mockReturnValue({ ...cached, preview: true });
  const { rerender } = render(captain);
  expect(screen.queryByRole("list")).toBeNull();
  read.mockReturnValue({ ...cached, loading: true });
  rerender(<OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit />);
  expect(screen.queryByRole("link")).toBeNull();
  read.mockReturnValue({ ...cached, error: "Failed" });
  rerender(<OverviewNextStep status="PLANNING" now={new Date()} tripId="dalat" canEdit />);
  expect(screen.queryByRole("list")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(ready.reload).toHaveBeenCalledOnce();
});
