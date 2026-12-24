import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { PollSnapshot } from "@/features/trips/domain/polls";
import { createPoll, listPolls, vote } from "@/features/trips/infrastructure/polls-api";
import { PollPanel } from "@/features/trips/presentation/overview-polls";
import { TripDraftsProvider } from "@/features/trips/presentation/trip-drafts";
import { TripPreviewProvider } from "@/features/trips/presentation/trip-previews";

vi.mock("@/features/trips/infrastructure/polls-api", () => ({ createPoll: vi.fn(), listPolls: vi.fn(), vote: vi.fn() }));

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

it("loads the dedicated panel once and rejects stale controls after a newer membership check", async () => {
  render(<PollPanel tripId="one" terminal={false} />);
  await screen.findByText("New poll");
  expect(listPolls).toHaveBeenCalledOnce();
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
  render(<TripPreviewProvider><PollPanel tripId="one" terminal={false} /></TripPreviewProvider>);
  fireEvent.click(await screen.findByText("River"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Trip access lost");
  expect(screen.queryByText("Private trail?")).toBeNull();
});

it("requires a fresh read after a concurrent close and keeps the final tally read-only", async () => {
  vi.mocked(vote).mockRejectedValue({ response: { status: 409, data: { detail: "Voting has closed." } } });
  render(<PollPanel tripId="one" terminal={false} />);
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
  render(<PollPanel tripId="one" terminal />);
  await screen.findByText("Read-only · 0 votes");
  expect(screen.queryByText("New poll")).toBeNull();
  expect(screen.queryByRole("button", { name: /River/ })).toBeNull();
});

it("discards the captain's draft if a reconnect reveals a role change", async () => {
  render(<PollPanel tripId="one" terminal={false} />);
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

it("reports participation and vote shares in place without relying on the bars", async () => {
  const poll = snapshot.polls[0];
  vi.mocked(vote).mockResolvedValue({
    ...snapshot,
    polls: [{ ...poll, total: 3, my_choice_id: "a",
      choices: [{ ...poll.choices[0], votes: 2 }, { ...poll.choices[1], votes: 1 }] }],
  });
  render(<PollPanel tripId="one" terminal={false} />);
  const river = await screen.findByRole("button", { name: /^River/ });
  expect(river).toHaveTextContent("0%");
  fireEvent.click(river);
  expect(river).toHaveTextContent("Saving…");
  await waitFor(() => expect(river).toHaveAttribute("aria-pressed", "true"));
  expect(river).toHaveTextContent("Your vote");
  expect(river).toHaveTextContent("67%");
  expect(button(/^Hill/)).toHaveTextContent("33%");
  const participation = screen.getByText("Open · 3 votes");
  expect(participation).toHaveAttribute("role", "status");
  expect(participation).toHaveTextContent("Private trail? Open · 3 votes");
});

it("keeps a started poll through Escape and a lookup, and asks before Cancel discards it", async () => {
  const visit = (shown: boolean) => (
    <TripDraftsProvider>{shown && <PollPanel tripId="one" terminal={false} />}</TripDraftsProvider>
  );
  const view = render(visit(true));
  fireEvent.click(await screen.findByText("New poll"));
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Which trail?" } });
  fireEvent.change(screen.getByLabelText("Choice 2"), { target: { value: "Hill" } });
  fireEvent.keyDown(screen.getByLabelText("Question"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  view.rerender(visit(false));
  view.rerender(visit(true));
  fireEvent.click(await screen.findByText("Resume poll"));
  expect(screen.getByLabelText("Question")).toHaveValue("Which trail?");
  expect(screen.getByLabelText("Choice 2")).toHaveValue("Hill");

  fireEvent.click(button("Cancel"));
  fireEvent.click(await screen.findByRole("button", { name: "Keep Editing" }));
  expect(screen.getByLabelText("Question")).toHaveValue("Which trail?");
  fireEvent.click(button("Cancel"));
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(await screen.findByText("New poll"));
  expect(screen.getByLabelText("Question")).toHaveValue("");
  expect(createPoll).not.toHaveBeenCalled();
});

it("resumes a failed poll with the same request and clears it once created", async () => {
  vi.mocked(createPoll).mockRejectedValueOnce(new Error("Network Error")).mockResolvedValueOnce(snapshot);
  render(<TripDraftsProvider><PollPanel tripId="one" terminal={false} /></TripDraftsProvider>);
  fireEvent.click(await screen.findByText("New poll"));
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Which trail?" } });
  fireEvent.change(screen.getByLabelText("Choice 1"), { target: { value: "River" } });
  fireEvent.change(screen.getByLabelText("Choice 2"), { target: { value: "Hill" } });
  fireEvent.click(button("Create poll"));
  expect(await screen.findByText("Could not confirm the change. Refresh or try again.")).toBeVisible();
  fireEvent.keyDown(screen.getByLabelText("Question"), { key: "Escape" });
  fireEvent.click(await screen.findByText("Resume poll"));
  fireEvent.click(button("Create poll"));
  await screen.findByText("New poll");
  const [first, retry] = vi.mocked(createPoll).mock.calls;
  expect(retry[1]).toEqual(first[1]);
  expect(first[1]).toMatchObject({ question: "Which trail?", choices: ["River", "Hill"] });
  fireEvent.click(button("New poll"));
  expect(screen.getByLabelText("Question")).toHaveValue("");
});

it("drops a started poll when a read shows the captain role is gone", async () => {
  render(<TripDraftsProvider><PollPanel tripId="one" terminal={false} /></TripDraftsProvider>);
  fireEvent.click(await screen.findByText("New poll"));
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Which trail?" } });
  fireEvent.keyDown(screen.getByLabelText("Question"), { key: "Escape" });
  await screen.findByText("Resume poll");
  vi.mocked(listPolls).mockResolvedValueOnce({ ...snapshot, can_manage: false });
  fireEvent.click(button("Refresh polls"));
  await waitFor(() => expect(screen.queryByText("Resume poll")).toBeNull());
  fireEvent.click(button("Refresh polls"));
  fireEvent.click(await screen.findByText("New poll"));
  expect(screen.getByLabelText("Question")).toHaveValue("");
});

it("does not offer a poll again when its save lands after a lookup", async () => {
  const sent = Promise.withResolvers<PollSnapshot>();
  vi.mocked(createPoll).mockReturnValueOnce(sent.promise);
  const visit = (shown: boolean) => (
    <TripDraftsProvider>{shown && <PollPanel tripId="one" terminal={false} />}</TripDraftsProvider>
  );
  const view = render(visit(true));
  fireEvent.click(await screen.findByText("New poll"));
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Which trail?" } });
  fireEvent.change(screen.getByLabelText("Choice 1"), { target: { value: "River" } });
  fireEvent.change(screen.getByLabelText("Choice 2"), { target: { value: "Hill" } });
  fireEvent.click(button("Create poll"));
  view.rerender(visit(false));
  await act(async () => sent.resolve(snapshot));
  view.rerender(visit(true));
  expect(await screen.findByText("New poll")).toBeVisible();
  expect(screen.queryByText("Resume poll")).toBeNull();
});

it("keeps a started poll through a retried read and a conflict that closes the form", async () => {
  const visit = (shown: boolean) => (
    <TripDraftsProvider>{shown && <PollPanel tripId="one" terminal={false} />}</TripDraftsProvider>
  );
  const view = render(visit(true));
  fireEvent.click(await screen.findByText("New poll"));
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Which trail?" } });
  vi.mocked(listPolls).mockRejectedValueOnce(new Error("Offline"));
  fireEvent(window, new Event("online"));
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  // Leave while the retried read is still loading.
  view.rerender(visit(false));
  view.rerender(visit(true));
  fireEvent.click(await screen.findByText("Resume poll"));
  expect(screen.getByLabelText("Question")).toHaveValue("Which trail?");

  fireEvent.change(screen.getByLabelText("Choice 1"), { target: { value: "River" } });
  fireEvent.change(screen.getByLabelText("Choice 2"), { target: { value: "Hill" } });
  vi.mocked(createPoll).mockRejectedValueOnce({ response: { status: 409, data: { detail: "Refresh polls." } } });
  fireEvent.click(button("Create poll"));
  expect(await screen.findByText("Refresh polls.")).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button("Retry"));
  fireEvent.click(await screen.findByText("Resume poll"));
  expect(screen.getByLabelText("Question")).toHaveValue("Which trail?");
  expect(screen.getByLabelText("Choice 2")).toHaveValue("Hill");
});

it("keeps edits made to a resumed poll when the earlier save lands", async () => {
  const sent = Promise.withResolvers<PollSnapshot>();
  vi.mocked(createPoll).mockReturnValueOnce(sent.promise);
  const visit = (shown: boolean) => (
    <TripDraftsProvider>{shown && <PollPanel tripId="one" terminal={false} />}</TripDraftsProvider>
  );
  const view = render(visit(true));
  fireEvent.click(await screen.findByText("New poll"));
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Which trail?" } });
  fireEvent.change(screen.getByLabelText("Choice 1"), { target: { value: "River" } });
  fireEvent.change(screen.getByLabelText("Choice 2"), { target: { value: "Hill" } });
  fireEvent.click(button("Create poll"));
  view.rerender(visit(false));
  view.rerender(visit(true));
  fireEvent.click(await screen.findByText("Resume poll"));
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Which lake?" } });
  fireEvent.keyDown(screen.getByLabelText("Question"), { key: "Escape" });
  await act(async () => sent.resolve(snapshot));
  fireEvent.click(await screen.findByText("Resume poll"));
  expect(screen.getByLabelText("Question")).toHaveValue("Which lake?");
  // The first request created a poll, so the edited one is sent as a new request.
  vi.mocked(createPoll).mockResolvedValueOnce(snapshot);
  fireEvent.click(button("Create poll"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const [first, second] = vi.mocked(createPoll).mock.calls;
  expect(second[1]).toMatchObject({ question: "Which lake?" });
  expect(second[1].request_id).not.toBe(first[1].request_id);
});

it("sends edits made while a resumed poll is open as a new request once the earlier save lands", async () => {
  const sent = Promise.withResolvers<PollSnapshot>();
  vi.mocked(createPoll).mockReturnValueOnce(sent.promise).mockResolvedValueOnce(snapshot);
  const visit = (shown: boolean) => (
    <TripDraftsProvider>{shown && <PollPanel tripId="one" terminal={false} />}</TripDraftsProvider>
  );
  const view = render(visit(true));
  fireEvent.click(await screen.findByText("New poll"));
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Which trail?" } });
  fireEvent.change(screen.getByLabelText("Choice 1"), { target: { value: "River" } });
  fireEvent.change(screen.getByLabelText("Choice 2"), { target: { value: "Hill" } });
  fireEvent.click(button("Create poll"));
  view.rerender(visit(false));
  view.rerender(visit(true));
  fireEvent.click(await screen.findByText("Resume poll"));
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Which lake?" } });
  await act(async () => sent.resolve(snapshot));
  fireEvent.change(screen.getByLabelText("Choice 2"), { target: { value: "Pond" } });
  fireEvent.click(button("Create poll"));
  // The open dialog is also titled "New poll".
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const [first, second] = vi.mocked(createPoll).mock.calls;
  expect(second[1]).toMatchObject({ question: "Which lake?", choices: ["River", "Pond"] });
  expect(second[1].request_id).not.toBe(first[1].request_id);
  fireEvent.click(button("New poll"));
  expect(screen.getByLabelText("Question")).toHaveValue("");
});
