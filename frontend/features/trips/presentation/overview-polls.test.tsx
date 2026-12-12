import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { PollSnapshot } from "@/features/trips/domain/polls";
import { listPolls, vote } from "@/features/trips/infrastructure/polls-api";
import { OverviewPolls } from "@/features/trips/presentation/overview-polls";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";

vi.mock("@/features/trips/infrastructure/polls-api", () => ({ listPolls: vi.fn(), vote: vi.fn() }));

const snapshot: PollSnapshot = {
  can_manage: true, can_vote: true,
  polls: [{
    id: "one", question: "Private trail?", closed: false, total: 0, my_choice_id: null,
    choices: [{ id: "a", label: "River", votes: 0 }, { id: "b", label: "Hill", votes: 0 }],
  }],
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listPolls).mockResolvedValue(snapshot);
});

it("does not fetch collapsed polls or restore stale controls after a newer membership check", async () => {
  render(<OverviewPolls tripId="one" terminal={false} />);
  expect(listPolls).not.toHaveBeenCalled();
  fireEvent.click(button(/^Polls/));
  await screen.findByText("New poll");
  let respond!: (value: PollSnapshot) => void;
  vi.mocked(listPolls).mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }))
    .mockResolvedValueOnce({ ...snapshot, can_manage: false });
  fireEvent.click(button("Refresh polls"));
  expect(button("New poll")).toBeDisabled();
  fireEvent.click(button(/^River/));
  expect(vote).not.toHaveBeenCalled();
  fireEvent(window, new Event("online"));
  await waitFor(() => expect(screen.queryByText("New poll")).toBeNull());
  await act(async () => respond(snapshot));
  expect(screen.queryByText("Close voting")).toBeNull();
  expect(button(/^River/)).toHaveAttribute("aria-disabled", "false");
});

it("removes private data when a write reveals membership loss", async () => {
  vi.mocked(vote).mockRejectedValue({ response: { status: 404, data: { error_code: "TRIP_NOT_FOUND" } } });
  render(<TripPreviewProvider><OverviewPolls tripId="one" terminal={false} /></TripPreviewProvider>);
  fireEvent.click(button(/^Polls/));
  fireEvent.click(await screen.findByText("River"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Trip access lost");
  expect(screen.queryByText("Private trail?")).toBeNull();
});

it("requires a fresh read after a concurrent close and keeps the final tally read-only", async () => {
  vi.mocked(vote).mockRejectedValue({ response: { status: 409, data: { detail: "Voting has closed." } } });
  render(<OverviewPolls tripId="one" terminal={false} />);
  fireEvent.click(button(/^Polls/));
  fireEvent.click(await screen.findByText("River"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Voting has closed.");
  expect(screen.queryByText("River")).toBeNull();
  vi.mocked(listPolls).mockResolvedValue({ ...snapshot, polls: [{ ...snapshot.polls[0], closed: true }] });
  fireEvent.click(button("Retry"));
  await screen.findByText("Closed · 0 votes");
  expect(screen.queryByRole("button", { name: /River/ })).toBeNull();
  expect(screen.queryByText(/Tie/)).toBeNull();
});

it("keeps a terminal trip read-only even if the response still permits writes", async () => {
  render(<OverviewPolls tripId="one" terminal />);
  fireEvent.click(button(/^Polls/));
  await screen.findByText("Read-only · 0 votes");
  expect(screen.queryByText("New poll")).toBeNull();
  expect(screen.queryByRole("button", { name: /River/ })).toBeNull();
});

it("discards the captain's draft if a reconnect reveals a role change", async () => {
  render(<OverviewPolls tripId="one" terminal={false} />);
  fireEvent.click(button(/^Polls/));
  fireEvent.click(await screen.findByText("New poll"));
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Which trail?" } });
  vi.mocked(listPolls).mockResolvedValueOnce({ ...snapshot, can_manage: false });
  fireEvent(window, new Event("online"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByText("New poll")).toBeNull();
  fireEvent.click(button("Refresh polls"));
  fireEvent.click(await screen.findByText("New poll"));
  expect(screen.getByLabelText("Question")).toHaveValue("");
});
