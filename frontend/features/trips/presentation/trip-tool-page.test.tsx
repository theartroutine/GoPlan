import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import ChecklistPage from "@/app/(shell)/trips/[tripId]/checklist/page";
import DocumentsPage from "@/app/(shell)/trips/[tripId]/documents/page";
import PollsPage from "@/app/(shell)/trips/[tripId]/polls/page";
import type { Checklist } from "@/features/checklists/domain/checklist";
import { getChecklist } from "@/features/checklists/infrastructure/checklist-api";
import { listDocuments, original } from "@/features/documents/api";
import { listPolls } from "@/features/trips/infrastructure/polls-api";
import { TripPreviewProvider } from "./trip-previews";

const trip = { status: "PLANNING" };
const context: { tripId: string; data: { trip: typeof trip } | null } = { tripId: "one", data: { trip } };
vi.mock("./trip-context", () => ({ useTripContext: () => context }));
vi.mock("@/features/checklists/infrastructure/checklist-api", () => ({ getChecklist: vi.fn() }));
vi.mock("@/features/trips/infrastructure/polls-api", () => ({ listPolls: vi.fn() }));
vi.mock("@/features/documents/api", () => ({ listDocuments: vi.fn(), original: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  trip.status = "PLANNING";
  context.tripId = "one";
  context.data = { trip };
});

it("opens polls directly and disables voting when the trip ends", async () => {
  vi.mocked(listPolls).mockResolvedValue({
    can_manage: true, can_vote: true,
    polls: [{
      id: "a", question: "Which stop?", closed: false, total: 0, my_choice_id: null,
      choices: [{ id: "1", label: "Beach", votes: 0 }, { id: "2", label: "Lake", votes: 0 }],
    }],
  });
  const view = render(<PollsPage />);
  expect(screen.getByRole("heading", { level: 1, name: "Polls" })).toBeVisible();
  expect(await screen.findByRole("button", { name: /Beach/ })).toBeEnabled();
  expect(listPolls).toHaveBeenCalledExactlyOnceWith("one", expect.any(AbortSignal));
  trip.status = "COMPLETED";
  view.rerender(<PollsPage />);
  expect(screen.queryByRole("button", { name: /Beach/ })).toBeNull();
  expect(screen.queryByText("New poll")).toBeNull();
});

it("loads the checklist independently of Timeline and respects a closed trip", async () => {
  trip.status = "CANCELLED";
  vi.mocked(getChecklist).mockResolvedValue({
    membership_id: "me", writable: true, can_manage: true, members: [],
    tasks: [{ id: "1", title: "Book ferry", version: 1, assignee_id: "me", completed_at: null }],
  });
  render(<ChecklistPage />);
  expect(screen.getByRole("heading", { level: 1, name: "Checklist" })).toBeVisible();
  expect(await screen.findByRole("checkbox", { name: "Book ferry" })).toBeDisabled();
  expect(getChecklist).toHaveBeenCalledExactlyOnceWith("one", expect.any(AbortSignal));
  expect(screen.queryByText("Add task")).toBeNull();
});

it("reads the checklist only after trip detail loads and ignores a previous trip's late list", async () => {
  const pending = Promise.withResolvers<Checklist>();
  const task = { id: "1", title: "Book ferry", version: 1, assignee_id: "me", completed_at: null };
  vi.mocked(getChecklist).mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ membership_id: "me", writable: true, can_manage: true, members: [], tasks: [] });
  context.data = null;
  const view = render(<ChecklistPage />);
  await act(async () => {});
  expect(getChecklist).not.toHaveBeenCalled();
  context.data = { trip };
  view.rerender(<ChecklistPage />);
  expect(await screen.findByRole("status")).toHaveTextContent("Loading checklist...");
  expect(getChecklist).toHaveBeenCalledExactlyOnceWith("one", expect.any(AbortSignal));
  context.tripId = "two";
  view.rerender(<ChecklistPage />);
  expect(await screen.findByText("No tasks yet.")).toBeVisible();
  expect(getChecklist).toHaveBeenLastCalledWith("two", expect.any(AbortSignal));
  expect(vi.mocked(getChecklist).mock.calls[0][1]?.aborted).toBe(true);
  await act(async () => pending.resolve({ membership_id: "me", writable: true, can_manage: true, members: [], tasks: [task] }));
  expect(screen.queryByText("Book ferry")).toBeNull();
});

const vault = {
  viewer_id: "me", membership_id: "member", activities: [], terminal: false,
  documents: [{
    id: "1", name: "ticket.png", content_type: "image/png", size: 1,
    shared: false, activity_id: null, is_owner: true, version: 1,
  }],
};

it("shows the vault inline without fetching originals and clears it on lost access", async () => {
  vi.mocked(listDocuments).mockResolvedValueOnce(vault).mockRejectedValueOnce({ response: { status: 404 } });
  render(<TripPreviewProvider><DocumentsPage /></TripPreviewProvider>);
  expect(screen.getByRole("heading", { level: 1, name: "Documents" })).toBeVisible();
  expect(await screen.findByRole("article", { name: "ticket.png" })).toBeVisible();
  expect(listDocuments).toHaveBeenCalledExactlyOnceWith("one", expect.any(AbortSignal));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Only you")).toBeVisible();
  expect(screen.getByRole("button", { name: "Add file" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Save for offline" })).toBeVisible();
  expect(original).not.toHaveBeenCalled();
  fireEvent(window, new Event("online"));
  expect(await screen.findByText(/Trip access lost/)).toBeVisible();
  expect(screen.queryByText("ticket.png")).toBeNull();
});

it("withdraws pending sharing and offline actions as soon as the trip ends", async () => {
  vi.mocked(listDocuments).mockResolvedValue(vault);
  const view = render(<DocumentsPage />);
  const manage = await screen.findByRole("button", { name: "Manage ticket.png" });
  fireEvent.keyDown(manage, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Share" }));
  expect(screen.getByText(/all current and future active members/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Share with trip" })).toBeVisible();
  trip.status = "COMPLETED";
  view.rerender(<DocumentsPage />);
  expect(screen.queryByRole("button", { name: /Share|Save for offline/ })).toBeNull();
  expect(screen.queryByLabelText("Add a private file")).toBeNull();
  fireEvent.keyDown(manage, { key: "Enter" });
  expect(await screen.findByRole("menuitem", { name: "Remove" })).toBeEnabled();
  expect(screen.queryByRole("menuitem", { name: "Share" })).toBeNull();
});
