import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { ChatRoom } from "@/features/chat/presentation/chat-room";
import { ExpensesTab } from "./expenses-tab";
import { TimelineTab } from "./timeline-tab";
import { TripLayoutClient } from "./trip-layout-client";
import { buildTimelineActivity, buildTimelineResponse, buildTimelineSection } from "./timeline-test-helpers";
import {
  buildExpenseDashboardResponse,
  buildExpenseDetailResponse,
  buildExpenseListItem,
  buildTripSettlement,
  mockWideScreen,
} from "./expenses-test-helpers";

const api = vi.hoisted(() => ({
  bffGetTrip: vi.fn(),
  bffGetTimeline: vi.fn(),
  bffUpdateTimelineActivityStatus: vi.fn(),
  bffPatchTimelineActivity: vi.fn(),
  createExpense: vi.fn(),
  updateExpense: vi.fn(),
  deleteExpense: vi.fn(),
  getExpensesDashboard: vi.fn(),
  listProposals: vi.fn(),
  decideProposal: vi.fn(),
  getExpenseDetail: vi.fn(),
  replace: vi.fn(),
  on: vi.fn(),
  send: vi.fn(),
  getStatus: () => "connected",
  onStatusChange: () => () => {},
  user: { id: "user-payer" } as { id: string } | null,
  search: "",
  path: "",
}));

vi.mock("@/features/chat/application/use-trip-chat", () => ({
  useTripChat: () => ({ status: "kicked" }),
}));
vi.mock("@/features/realtime/application/ws-context", () => ({
  useWebSocket: () => ({ status: "connected" }),
}));
vi.mock("./overview-action-strip", () => ({ OverviewActionStrip: () => null }));
vi.mock("@/features/trips/infrastructure/trips-api", () => api);
vi.mock("@/features/trips/infrastructure/expenses-api", () => api);
vi.mock("@/features/trips/infrastructure/expense-proposals-api", () => api);
vi.mock("@/features/auth/application/auth-context", () => ({ useAuth: () => ({ user: api.user }) }));
vi.mock("@/features/notifications/presentation/notification-bell", () => ({ NotificationBell: () => null }));
vi.mock("@/features/realtime/infrastructure/ws-manager", () => ({ wsManager: api }));
// The real button ignores clicks while disabled. Expose its handler to check that it refuses too.
vi.mock("@/shared/ui/alert-dialog", async (load) => {
  const actual = await load<typeof import("@/shared/ui/alert-dialog")>();
  return {
    ...actual,
    AlertDialogAction: (props: ComponentProps<typeof actual.AlertDialogAction>) => (
      <>
        <actual.AlertDialogAction {...props} />
        <button type="button" hidden data-testid="confirm-handler" onClick={props.onClick} />
      </>
    ),
  };
});
vi.mock("next/navigation", () => ({
  usePathname: () => api.path,
  useSearchParams: () => new URLSearchParams(api.search),
  useRouter: () => ({ replace: api.replace }),
}));

function visit(tab: "timeline" | "expenses", search = "", tripId = "trip") {
  api.path = `/trips/${tripId}/${tab}`;
  api.search = search;
  return (
    <TripLayoutClient tripId={tripId}>
      {tab === "timeline" ? <TimelineTab /> : <ExpensesTab />}
    </TripLayoutClient>
  );
}

const timeline = buildTimelineResponse({
  permissions: { can_create_sections: true, can_edit_timeline: true, can_manage_custom_types: true },
  sections: [buildTimelineSection({
    activities: [buildTimelineActivity({
      capabilities: { can_edit: true, can_delete: true, can_update_status: true },
    })],
  })],
});
const expenses = buildExpenseDashboardResponse({
  permissions: { can_manage_expenses: true },
  settlement: buildTripSettlement(),
});

function invalidate(domain: "timeline" | "expenses" | "trip") {
  const hint = api.on.mock.calls.find(([event]) => event === "trip.invalidated")?.[1];
  act(() => hint({ trip_id: "trip", domain }));
}

async function editContribution() {
  api.getExpensesDashboard.mockResolvedValue(buildExpenseDashboardResponse({
    permissions: { can_manage_expenses: true },
  }));
  render(visit("expenses"));
  fireEvent.click(await screen.findByRole("button", { name: "Open Dinner in Da Nang" }));
  fireEvent.click(await screen.findByRole("button", { name: "Edit contribution for Linh Tran" }));
}

describe("trip tab revisits", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.on.mockReturnValue(() => {});
    api.user = { id: "user-payer" };
    api.bffGetTrip.mockResolvedValue({ trip: { status: "PLANNING" }, members: [], my_membership: { role: "CAPTAIN" } });
    api.bffGetTimeline.mockResolvedValue(timeline);
    api.getExpensesDashboard.mockResolvedValue(expenses);
    api.listProposals.mockResolvedValue([]);
    api.getExpenseDetail.mockResolvedValue(buildExpenseDetailResponse());
  });

  it("shows cached days read-only and resolves deep links only after revalidation", async () => {
    const { rerender } = render(visit("timeline"));
    await screen.findByText("Add day");
    rerender(visit("expenses"));
    await screen.findByText("I sent it");
    const next = Promise.withResolvers<typeof timeline>();
    api.bffGetTimeline.mockReturnValueOnce(next.promise);
    api.replace.mockClear();
    rerender(visit("timeline", "day=sec_1&activity=new"));
    expect(screen.queryByTestId("timeline-skeleton")).toBeNull();
    expect(screen.getByText("Sample activity")).toBeVisible();
    expect(screen.queryByText("Add activity")).toBeNull();
    expect(screen.queryByRole("button", { name: "Change status" })).toBeNull();
    expect(api.replace).not.toHaveBeenCalled();
    next.resolve(buildTimelineResponse({
      sections: [buildTimelineSection({ activities: [buildTimelineActivity({ id: "new", title: "New stop" })] })],
    }));
    expect(await screen.findByText("New stop")).toBeVisible();
    expect(api.bffGetTimeline).toHaveBeenCalledTimes(2);
  });

  it("keeps the offline trigger but drops Add day while rechecking and after losing edit access", async () => {
    render(visit("timeline"));
    await screen.findByRole("button", { name: "Add day" });
    const offline = screen.getByRole("button", { name: "Save offline itinerary" });
    api.bffGetTimeline.mockResolvedValueOnce(buildTimelineResponse());
    invalidate("timeline");
    expect(screen.queryByRole("button", { name: "Add day" })).toBeNull();
    fireEvent.click(offline);
    expect(screen.getByRole("button", { name: "Save for offline" })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Save for offline" })).toBeEnabled());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(await screen.findByRole("button", { name: "Save offline itinerary" })).toBe(offline);
    expect(screen.queryByRole("button", { name: "Add day" })).toBeNull();
  });

  it("keeps expense names but waits for fresh money, actions, selection and detail", async () => {
    const { rerender } = render(visit("expenses"));
    await screen.findByText("I sent it");
    rerender(visit("timeline"));
    await screen.findByText("Day 1");
    const next = Promise.withResolvers<typeof expenses>();
    api.getExpensesDashboard.mockReturnValueOnce(next.promise);
    api.replace.mockClear();
    rerender(visit("expenses", "expense=new&q=Dinner"));
    expect(screen.queryByTestId("expenses-loading")).toBeNull();
    expect(screen.getByText("Dinner in Da Nang")).toBeVisible();
    expect(screen.queryByText("Total expenses")).toBeNull();
    expect(screen.queryByRole("region", { name: "Expense proposals" })).toBeNull();
    expect(api.listProposals).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Reopen settlement")).toBeNull();
    expect(screen.queryByText("I sent it")).toBeNull();
    expect(api.replace).not.toHaveBeenCalled();
    expect(api.getExpenseDetail).toHaveBeenCalledTimes(1);
    const fresh = buildExpenseDashboardResponse({
      expenses: [buildExpenseListItem({ id: "new", title: "Dinner at home" })],
    });
    // The search reads matching rows from Django once the fresh dashboard lands.
    api.getExpensesDashboard.mockResolvedValueOnce(fresh);
    next.resolve(fresh);
    await screen.findByText("Dinner at home");
    expect(screen.getByRole("searchbox")).toHaveValue("Dinner");
    await waitFor(() => expect(api.getExpensesDashboard).toHaveBeenCalledTimes(3));
    expect(api.getExpensesDashboard).toHaveBeenLastCalledWith("trip", expect.objectContaining({ q: "Dinner" }));
    await waitFor(() => expect(api.getExpenseDetail).toHaveBeenLastCalledWith("trip", "new", expect.anything()));
  });

  it("drops a former captain's private review on a denied decision without a socket event", async () => {
    api.getExpensesDashboard.mockResolvedValueOnce(buildExpenseDashboardResponse({
      permissions: { can_manage_expenses: true }, settlement: null,
    }));
    api.listProposals.mockResolvedValueOnce([{
      id: "proposal", title: "Private taxi", proposer: { id: "other", display_name: "Sam" },
      status: "PENDING", currency_code: "USD", total_amount: "20.00", participants: [],
    }]);
    api.decideProposal.mockRejectedValueOnce({
      response: { status: 403, data: { error_code: "PERMISSION_DENIED" } },
    });
    render(visit("expenses"));
    fireEvent.click(await screen.findByText("Private taxi"));
    api.bffGetTrip.mockResolvedValueOnce({ trip: { status: "PLANNING" }, members: [], my_membership: { role: "MEMBER" } });
    api.getExpensesDashboard.mockResolvedValueOnce(buildExpenseDashboardResponse({
      permissions: { can_manage_expenses: false }, settlement: null,
    }));
    fireEvent.click(screen.getByRole("button", { name: "Reject proposal" }));
    await screen.findByText("My proposals");
    expect(screen.queryByText("Private taxi")).toBeNull();
    expect(screen.queryByText("Approve and record payment")).toBeNull();
  });

  it("keeps trip access when the viewer can no longer update an activity", async () => {
    api.bffUpdateTimelineActivityStatus.mockRejectedValueOnce({
      response: { status: 403, data: { error_code: "PERMISSION_DENIED", detail: "No longer assigned." } },
    });
    render(visit("timeline", "day=sec_1"));
    fireEvent.keyDown(await screen.findByRole("button", { name: "Change status" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Start activity" }));
    await screen.findByText("No longer assigned.");
    expect(screen.getByText("Sample activity")).toBeVisible();
    expect(screen.queryByText(/Trip access lost/)).toBeNull();
  });

  it("shares the active read across switches and discards a pre-write response", async () => {
    const mutation = Promise.withResolvers<void>();
    api.bffUpdateTimelineActivityStatus.mockReturnValueOnce(mutation.promise);
    const { rerender } = render(visit("timeline", "day=sec_1"));
    fireEvent.keyDown(await screen.findByRole("button", { name: "Change status" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Start activity" }));
    rerender(visit("expenses"));
    await screen.findByText("Dinner in Da Nang");
    const old = Promise.withResolvers<typeof timeline>();
    api.bffGetTimeline.mockReturnValueOnce(old.promise).mockResolvedValueOnce(buildTimelineResponse({
      sections: [buildTimelineSection({ label: "Updated day" })],
    }));
    rerender(visit("timeline"));
    rerender(visit("expenses"));
    rerender(visit("timeline"));
    await waitFor(() => expect(api.bffGetTimeline).toHaveBeenCalledTimes(2));
    mutation.resolve();
    await screen.findByText("Updated day");
    await act(async () => old.resolve(timeline));
    expect(screen.queryByText("Day 1")).toBeNull();
    expect(api.bffGetTimeline).toHaveBeenCalledTimes(3);
    rerender(visit("expenses"));
    rerender(visit("timeline"));
    expect(screen.getByText("Updated day")).toBeVisible();
  });

  it("retries failed refreshes without leaving old permission or expense state", async () => {
    const { rerender } = render(visit("expenses"));
    await screen.findByText("I sent it");
    rerender(visit("timeline"));
    await screen.findByText("Add day");
    api.getExpensesDashboard.mockRejectedValueOnce(new Error("offline"));
    rerender(visit("expenses"));
    fireEvent.click(await screen.findByText("Try again"));
    expect(screen.getByTestId("expenses-loading")).toBeVisible();
    await screen.findByText("I sent it");
    api.bffGetTimeline.mockRejectedValueOnce(new Error("offline"));
    rerender(visit("timeline"));
    await screen.findByText("Failed to load timeline.");
    expect(screen.queryByText("Day 1")).toBeNull();
    fireEvent.click(screen.getByText("Try again"));
    await screen.findByText("Add day");
  });

  it.each([401, 403, 404])("drops both tabs when an inactive read returns %i", async (status) => {
    const { rerender } = render(visit("expenses"));
    await screen.findByText("Dinner in Da Nang");
    const denied = Promise.withResolvers<typeof expenses>();
    api.getExpensesDashboard.mockReturnValueOnce(denied.promise);
    rerender(visit("timeline"));
    await screen.findByText("Day 1");
    rerender(visit("expenses"));
    rerender(visit("timeline"));
    denied.reject({ response: { status } });
    await screen.findByText(/Trip access lost/);
    rerender(visit("expenses"));
    expect(screen.queryByText("Dinner in Da Nang")).toBeNull();
    expect(screen.queryByText("Day 1")).toBeNull();
  });

  it.each(["viewer", "trip", "logout"])("isolates late reads after %s changes", async (change) => {
    const { rerender } = render(visit("timeline"));
    await screen.findByText("Day 1");
    const old = Promise.withResolvers<typeof expenses>();
    api.getExpensesDashboard.mockReturnValueOnce(old.promise);
    rerender(visit("expenses"));
    await waitFor(() => expect(api.getExpensesDashboard).toHaveBeenCalledTimes(1));
    const signal = api.getExpensesDashboard.mock.calls[0][1].signal;
    api.bffGetTimeline.mockReturnValueOnce(new Promise(() => {}));
    if (change === "viewer") api.user = { id: "other" };
    if (change === "logout") {
      api.user = null;
      rerender(visit("timeline"));
      api.user = { id: "user-payer" };
    }
    rerender(visit("timeline", "", change === "trip" ? "other" : "trip"));
    await screen.findByTestId("timeline-skeleton");
    expect(signal.aborted).toBe(true);
    await act(async () => old.reject({ response: { status: 403 } }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Day 1")).toBeNull();
  });

  it("unmounts private data on member removal before the trip recheck completes", async () => {
    render(visit("expenses"));
    await screen.findByText("Dinner in Da Nang");
    api.bffGetTrip.mockRejectedValueOnce({ response: { status: 404 } });
    const notify = api.on.mock.calls.find(([event]) => event === "notification")?.[1];
    act(() => notify({
      event: "created",
      notification: { notification_type: "TRIP_MEMBER_REMOVED", payload: { trip_id: "trip" } },
    }));
    expect(screen.queryByText("Dinner in Da Nang")).toBeNull();
    await screen.findByText(/Trip not found/);
  });

  it("honors a chat removal even without a separate notification", async () => {
    const { rerender } = render(visit("timeline"));
    await screen.findByText("Day 1");
    api.path = "/trips/trip/chat";
    rerender(
      <TripLayoutClient tripId="trip">
        <ChatRoom
          tripId="trip"
          currentUser={{ id: "user-payer", display_name: "Test", identify_tag: null, avatar_url: null }}
          isTerminal={false}
        />
      </TripLayoutClient>,
    );
    await screen.findByText(/Trip access lost/);
    rerender(visit("timeline"));
    expect(screen.queryByText("Day 1")).toBeNull();
  });

  it("clears both tabs when an expense detail reports lost membership", async () => {
    const { rerender } = render(visit("timeline"));
    await screen.findByText("Day 1");
    api.getExpenseDetail.mockRejectedValueOnce({
      response: { status: 404, data: { error_code: "TRIP_NOT_FOUND" } },
    });
    rerender(visit("expenses"));
    await screen.findByText(/Trip access lost/);
    rerender(visit("timeline"));
    expect(screen.queryByText("Day 1")).toBeNull();
  });

  it("allows discarding a draft during a spending cooldown without sending another request", async () => {
    await editContribution();
    api.getExpensesDashboard.mockRejectedValueOnce({ response: { status: 429, headers: { "retry-after": "60" } } });
    invalidate("expenses");
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("Spending will refresh automatically.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    const attempts = api.getExpensesDashboard.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.getExpensesDashboard).toHaveBeenCalledTimes(attempts);
  });

  it.each([false, true])("keeps a new expense draft on late save (refresh fails: %s)", async (fail) => {
    api.bffGetTrip.mockResolvedValue({
      trip: { status: "PLANNING" },
      members: [{ role: "CAPTAIN", user: { id: "user-payer", display_name: "Captain" } }],
      my_membership: { role: "CAPTAIN" },
    });
    const create = Promise.withResolvers<{ id: string }>();
    api.createExpense.mockReturnValueOnce(create.promise);
    const editable = buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } });
    api.getExpensesDashboard.mockResolvedValue(editable);
    const { rerender } = render(visit("expenses"));
    fireEvent.click(await screen.findByText("Add expense"));
    fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Bus" } });
    fireEvent.change(screen.getByLabelText("Total amount"), { target: { value: "100000" } });
    fireEvent.click(screen.getByRole("button", { name: "Create expense" }));
    rerender(visit("timeline"));
    await screen.findByText("Day 1");
    rerender(visit("expenses", "expense=expense-food"));
    fireEvent.click(await screen.findByText("Add expense"));
    fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Taxi" } });
    api.replace.mockClear();
    if (fail) api.getExpensesDashboard.mockRejectedValueOnce({ response: { status: 503 } });
    api.getExpensesDashboard.mockResolvedValueOnce({
      ...editable, expenses: [...editable.expenses, buildExpenseListItem({ id: "bus", title: "Bus" })],
    });
    await act(async () => create.resolve({ id: "bus" }));
    if (fail) {
      expect(screen.getByRole("alertdialog")).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    }
    expect(await screen.findByText("Bus")).toBeInTheDocument();
    expect(screen.getByLabelText("Expense name")).toHaveValue("Taxi");
    expect(api.replace).not.toHaveBeenCalled();
    // A retry after a failed read confirms the details as well.
    expect(api.getExpenseDetail).toHaveBeenCalledTimes(fail ? 4 : 3);
  });

  it("keeps a typed activity draft but blocks overwriting a concurrent edit", async () => {
    render(visit("timeline", "day=sec_1"));
    fireEvent.click(await screen.findByRole("button", { name: "Edit Sample activity" }));
    fireEvent.change(screen.getByLabelText("Title *"), { target: { value: "My draft" } });
    api.bffGetTimeline.mockResolvedValueOnce({
      ...timeline,
      sections: [buildTimelineSection({ activities: [buildTimelineActivity({ title: "Their edit" })] })],
    });
    invalidate("timeline");
    await screen.findByText("Their edit");
    expect(screen.getByLabelText("Title *")).toHaveValue("My draft");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("This activity changed");
    expect(api.bffPatchTimelineActivity).not.toHaveBeenCalled();
  });

  it("cancels deletion when the activity changes under the confirmation", async () => {
    render(visit("timeline", "day=sec_1"));
    fireEvent.click(await screen.findByRole("button", { name: "Delete Sample activity" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Sample activity");
    api.bffGetTimeline.mockResolvedValueOnce({
      ...timeline,
      sections: [buildTimelineSection({ activities: [buildTimelineActivity({ title: "New plan" })] })],
    });
    invalidate("timeline");
    await screen.findByText("New plan");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("keeps a draft visible but blocks a concurrent split-only change", async () => {
    const permissions = { can_manage_expenses: true };
    api.getExpensesDashboard.mockResolvedValue(buildExpenseDashboardResponse({ permissions }));
    render(visit("expenses"));
    fireEvent.click(await screen.findByRole("button", { name: "Open Dinner in Da Nang" }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit expense" }));
    fireEvent.click(screen.getByRole("radio", { name: "Percentages" }));
    fireEvent.change(screen.getByLabelText(/Percentage for Minh/), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText(/Percentage for Linh/), { target: { value: "90" } });
    expect(screen.getByRole("button", { name: "Save expense" })).toBeEnabled();
    api.getExpensesDashboard.mockResolvedValueOnce(buildExpenseDashboardResponse({
      permissions, expenses: [buildExpenseListItem({ updated_at: "2026-05-01T12:00:01Z", split_mode: "AMOUNT" })],
    }));
    invalidate("expenses");
    await screen.findByText(/This expense changed/);
    expect(screen.getByLabelText(/Percentage for Linh/)).toHaveValue("90");
    expect(screen.getByRole("button", { name: "Save expense" })).toBeDisabled();
  });

  it("cancels deletion when the expense changes under the confirmation", async () => {
    onTestFinished(mockWideScreen());
    const permissions = { can_manage_expenses: true };
    api.getExpensesDashboard.mockResolvedValue(buildExpenseDashboardResponse({ permissions }));
    render(visit("expenses"));
    fireEvent.click(await screen.findByRole("button", { name: "Open Dinner in Da Nang" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete expense" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Dinner in Da Nang");
    api.getExpensesDashboard.mockResolvedValueOnce(buildExpenseDashboardResponse({
      permissions, expenses: [buildExpenseListItem({ title: "Lunch" })],
    }));
    api.getExpenseDetail.mockResolvedValueOnce(buildExpenseDetailResponse({ title: "Lunch" }));
    invalidate("expenses");
    await screen.findByRole("button", { name: "Open Lunch" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  describe.each([
    { action: "Edit expense", confirm: "Save expense", write: api.updateExpense },
    { action: "Delete expense", confirm: "Confirm delete", write: api.deleteExpense },
  ])("$action during a refresh", ({ action, confirm, write }) => {
    const editing = action === "Edit expense";
    const manage = { permissions: { can_manage_expenses: true } };
    const newer = "2026-05-01T12:00:01Z";
    const other = buildExpenseListItem({ id: "expense-2", title: "Taxi" });
    const dashboard = (change = {}) => buildExpenseDashboardResponse({ ...manage, ...change });
    type Dashboard = ReturnType<typeof dashboard>;
    type Detail = ReturnType<typeof buildExpenseDetailResponse>;

    async function openDetails(search = "", change = {}) {
      onTestFinished(mockWideScreen());
      api.getExpensesDashboard.mockResolvedValue(dashboard(change));
      const view = render(visit("expenses", search));
      fireEvent.click(await screen.findByRole("button", { name: "Open Dinner in Da Nang" }));
      const opener = await screen.findByRole("button", { name: action });
      await act(async () => {});
      return { opener, view };
    }
    function openAction(opener: HTMLElement) {
      opener.focus();
      expect(opener).toHaveFocus();
      fireEvent.click(opener);
      if (editing) fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Late dinner" } });
    }
    async function openWhileRefreshing(change = {}) {
      const { opener, view } = await openDetails("", change);
      const list = Promise.withResolvers<Dashboard>();
      const detail = Promise.withResolvers<Detail>();
      api.getExpensesDashboard.mockReturnValueOnce(list.promise);
      api.getExpenseDetail.mockReturnValueOnce(detail.promise);
      const reads = api.getExpenseDetail.mock.calls.length;
      invalidate("expenses");
      await waitFor(() => expect(api.getExpenseDetail).toHaveBeenCalledTimes(reads + 1));
      openAction(opener);
      return { list, detail, view };
    }
    // The dialog is open, its button is off, and the code behind the button refuses as well.
    async function expectBlocked() {
      expect(screen.getByRole("button", { name: confirm })).toBeDisabled();
      if (editing) fireEvent.submit(screen.getByLabelText("Expense name").closest("form")!);
      else fireEvent.click(screen.getByTestId("confirm-handler"));
      await act(async () => {});
      expect(write).not.toHaveBeenCalled();
    }
    function expectClosed() {
      expect(screen.queryByRole("button", { name: confirm })).toBeNull();
      expect(write).not.toHaveBeenCalled();
    }
    async function expectWritesOnce() {
      await waitFor(() => expect(screen.getByRole("button", { name: confirm })).toBeEnabled());
      expect(screen.queryByText(/^Checking for changes/)).toBeNull();
      expect(write).not.toHaveBeenCalled();
      write.mockReturnValue(new Promise(() => {}));
      fireEvent.click(screen.getByRole("button", { name: confirm }));
      await waitFor(() => expect(write).toHaveBeenCalledOnce());
      expect(write.mock.calls[0].slice(0, 2)).toEqual(["trip", buildExpenseDetailResponse().id]);
      expect(JSON.stringify(write.mock.calls[0][2])).toContain(buildExpenseDetailResponse().updated_at);
    }

    it.each(["list", "detail"] as const)("waits for both reads when the %s answers first", async (first) => {
      const reads = await openWhileRefreshing();
      const answer = {
        list: () => reads.list.resolve(dashboard()),
        detail: () => reads.detail.resolve(buildExpenseDetailResponse()),
      };
      expect(screen.getByText(/^Checking for changes/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
      await expectBlocked();
      await act(async () => answer[first]());
      expect(screen.getByText(/^Checking for changes/)).toBeInTheDocument();
      await expectBlocked();
      await act(async () => answer[first === "list" ? "detail" : "list"]());
      await expectWritesOnce();
    });

    it("waits for the silent read after the trip subscription", async () => {
      const { opener } = await openDetails();
      const list = Promise.withResolvers<Dashboard>();
      const detail = Promise.withResolvers<Detail>();
      api.getExpensesDashboard.mockReturnValueOnce(list.promise);
      api.getExpenseDetail.mockReturnValueOnce(detail.promise);
      const joined = api.on.mock.calls.find(([event]) => event === "trip.subscribed")?.[1];
      act(() => joined({ trip_id: "trip" }));
      openAction(opener);
      await expectBlocked();
      await act(async () => list.resolve(dashboard()));
      await expectBlocked();
      await act(async () => detail.resolve(buildExpenseDetailResponse()));
      await expectWritesOnce();
    });

    it("reads the details again when the silent read failed and is retried", async () => {
      const { opener } = await openDetails();
      openAction(opener);
      api.getExpensesDashboard.mockRejectedValueOnce({ response: { status: 503 } });
      const joined = api.on.mock.calls.find(([event]) => event === "trip.subscribed")?.[1];
      await act(async () => joined({ trip_id: "trip" }));
      const detail = Promise.withResolvers<Detail>();
      api.getExpenseDetail.mockReturnValueOnce(detail.promise);
      const reads = api.getExpenseDetail.mock.calls.length;
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
      await waitFor(() => expect(screen.queryByText("Could not refresh trip data")).toBeNull());
      expect(api.getExpenseDetail).toHaveBeenCalledTimes(reads + 1);
      await expectBlocked();
      await act(async () => detail.resolve(buildExpenseDetailResponse()));
      await expectWritesOnce();
    });

    it.each([
      ["shows lost permission", { permissions: { can_manage_expenses: false } }],
      ["shows a finalized settlement, without new versions", {
        settlement: buildTripSettlement(), expenses: [buildExpenseListItem({ locked: true })],
      }],
    ])("reads the dashboard again when the filtered list, read last, %s", async (_, change) => {
      const { opener, view } = await openDetails("filter=missing");
      const page = Promise.withResolvers<Dashboard>();
      const latest = Promise.withResolvers<Dashboard>();
      const reads = { list: 0, dashboard: 0 };
      api.getExpensesDashboard.mockImplementation((_trip, params) => {
        if (params?.filter === "missing") return (reads.list += 1) === 1 ? page.promise : Promise.resolve(dashboard(change));
        return (reads.dashboard += 1) === 1 ? Promise.resolve(dashboard()) : latest.promise;
      });
      invalidate("expenses");
      await waitFor(() => expect(reads.list).toBe(1));
      await act(async () => {});
      openAction(opener);
      await act(async () => page.resolve(dashboard(change)));
      expect(reads.dashboard).toBe(2);
      await expectBlocked();
      await act(async () => latest.resolve(dashboard(change)));
      await waitFor(() => expect(screen.queryByText(/^Checking for changes/)).toBeNull());
      if (editing) await expectBlocked();
      else expectClosed();
      expect(reads.dashboard).toBe(2);
      // Another filter uses the same dashboard, so it cannot bring the action back.
      if (editing) fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      view.rerender(visit("expenses", api.replace.mock.lastCall?.[0].split("?")[1]));
      view.rerender(visit("expenses", "expense=expense-food"));
      await act(async () => {});
      expect(screen.queryByRole("button", { name: /expense edit$|^(Edit|Delete) expense$/ })).toBeNull();
      expect(write).not.toHaveBeenCalled();
    });

    it.each([
      ["a filtered page", false],
      ["the first of two filtered pages, before the second fails,", true],
    ])("never writes an older version that %s has already replaced", async (_name, secondFails) => {
      // Beyond the first rows, All shows neither the expense nor its version.
      const id = "11111111-2222-4333-8444-555555555555";
      const target = (updated_at?: string) => buildExpenseListItem({ id, ...(updated_at && { updated_at }) });
      const shown = { version: "" };
      api.getExpenseDetail.mockImplementation(async () => buildExpenseDetailResponse({ id }));
      const { opener } = await openDetails("filter=missing", { expenses: [target()] });
      api.getExpensesDashboard.mockImplementation(async (_, params) => {
        if (params?.cursor) throw { response: { status: 503 } };
        return params?.filter
          ? dashboard({ expenses: [target(shown.version)], next_cursor: secondFails ? "more" : null })
          : dashboard({ expenses: [other], expense_count: 51, next_cursor: "c50" });
      });
      openAction(opener);
      shown.version = newer;
      const details = api.getExpenseDetail.mock.calls.length;
      invalidate("expenses");
      // One read with the refresh, and one more for the version that the page showed. A failed list
      // leaves that to its retry.
      const expected = details + (secondFails ? 1 : 2);
      await waitFor(() => expect(api.getExpenseDetail).toHaveBeenCalledTimes(expected));
      await act(async () => { await new Promise((done) => setTimeout(done, 300)); });
      await expectBlocked();
      const again = { name: editing ? "Resume expense edit" : action, hidden: true };
      if (!secondFails) fireEvent.keyDown(screen.getByRole(editing ? "dialog" : "alertdialog"), { key: "Escape" });
      fireEvent.click(screen.getByRole("button", { name: /^All/, hidden: true }));
      await act(async () => {});
      // After a failed read the dialog that is open stays blocked, and no other one opens.
      if (secondFails) expect(screen.queryByRole("button", again)).toBeNull();
      else fireEvent.click(screen.getByRole("button", again));
      await expectBlocked();
      expect(api.getExpenseDetail).toHaveBeenCalledTimes(expected);

      // All does not list the expense, so only the retry can bring its details up to date. It stays
      // for as long as they are old.
      fireEvent.keyDown(screen.getByRole(editing ? "dialog" : "alertdialog"), { key: "Escape" });
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await act(async () => { await new Promise((done) => setTimeout(done, 300)); });
      expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
      fireEvent.click(await screen.findByRole("button", { name: editing ? "Resume expense edit" : action }));
      await expectBlocked();
      fireEvent.keyDown(screen.getByRole(editing ? "dialog" : "alertdialog"), { key: "Escape" });

      // Once the details are current, an edit of the old version is refused and a new deletion works.
      const current = api.getExpenseDetail.mock.calls.length;
      api.getExpenseDetail.mockImplementation(async () => buildExpenseDetailResponse({ id, updated_at: newer }));
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(api.getExpenseDetail).toHaveBeenCalledTimes(current + 1));
      await act(async () => {});
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      fireEvent.click(await screen.findByRole("button", { name: editing ? "Resume expense edit" : action }));
      if (editing) return expectBlocked();
      write.mockReturnValue(new Promise(() => {}));
      fireEvent.click(screen.getByRole("button", { name: confirm }));
      await waitFor(() => expect(write).toHaveBeenCalledWith("trip", id, newer));
    });

    // The dashboard answers with the same object while nothing on it changes, as it does for a 304.
    describe("with an unchanged dashboard and a filtered list", () => {
      const id = "11111111-2222-4333-8444-555555555555";
      const counts = { expense_count: 6, expense_counts: { all: 6, attention: 2, missing: 1, overfunded: 1 } };
      const counted = (change = {}) => dashboard({ ...counts, ...change });
      const target = (change = {}) => buildExpenseListItem({ id, ...change });
      const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 300)); });
      const close = () => fireEvent.keyDown(screen.getByRole(editing ? "dialog" : "alertdialog"), { key: "Escape" });
      const reopen = async () =>
        fireEvent.click(await screen.findByRole("button", { name: editing ? "Resume expense edit" : action }));
      // The page behind an open dialog. A dialog can outlive a filter change, for example with Back.
      const behind = (name: string | RegExp) => screen.getByRole("button", { name, hidden: true });
      const goTo = (filter: RegExp) => fireEvent.click(behind(filter));
      const retry = () => fireEvent.click(behind("Try again"));
      const expectNoOpeners = () => expect(screen.queryAllByRole("button", {
        name: /^(Edit expense|Delete expense|Resume expense edit)$/, hidden: true,
      })).toHaveLength(0);
      async function expectOneWrite(version = buildExpenseDetailResponse().updated_at) {
        await waitFor(() => expect(screen.getByRole("button", { name: confirm })).toBeEnabled());
        write.mockReturnValue(new Promise(() => {}));
        fireEvent.click(screen.getByRole("button", { name: confirm }));
        await waitFor(() => expect(write).toHaveBeenCalledOnce());
        expect(write.mock.calls[0].slice(0, 2)).toEqual(["trip", id]);
        expect(JSON.stringify(write.mock.calls[0][2])).toContain(version);
      }
      async function openFiltered(all = counted({ expenses: [target()] })) {
        api.getExpenseDetail.mockImplementation(async () => buildExpenseDetailResponse({ id }));
        const { opener } = await openDetails("filter=missing", { ...counts, expenses: [target()] });
        const pages: Record<string, () => Promise<Dashboard>> = {
          missing: async () => counted({ expenses: [target()] }),
          attention: async () => counted({ expenses: [target()] }),
        };
        const answers = { all, pages };
        api.getExpensesDashboard.mockImplementation((_, params) =>
          params?.filter ? answers.pages[params.filter]() : Promise.resolve(answers.all));
        return { opener, answers };
      }
      const fail = () => Promise.reject({ response: { status: 503 } });

      it("never writes a version that only the dashboard has replaced", async () => {
        const { opener, answers } = await openFiltered();
        openAction(opener);
        // Paid in full by now: the dashboard has version 2, and Missing lists only other expenses.
        answers.all = dashboard({ expenses: [target({ updated_at: newer }), other] });
        answers.pages.missing = async () => dashboard({
          expenses: Array.from({ length: 50 }, (_, index) => buildExpenseListItem({ id: `row-${index}`, title: `Row ${index}` })),
          next_cursor: "more",
        });
        invalidate("expenses");
        await settle();
        await expectBlocked();
      });

      it("reads a failed page again after an unchanged dashboard, and keeps the retry while it fails", async () => {
        const { opener, answers } = await openFiltered();
        openAction(opener);
        answers.pages.missing = fail;
        invalidate("expenses");
        await settle();
        await expectBlocked();
        // Details read again on their own do not settle the list.
        const before = api.getExpenseDetail.mock.calls.length;
        fireEvent.click(behind("Open Dinner in Da Nang"));
        await settle();
        expect(api.getExpenseDetail).toHaveBeenCalledTimes(before + 1);
        await expectBlocked();
        retry();
        await settle();
        expect(behind("Try again")).toBeEnabled();
        await expectBlocked();
        close();
        // No new dialog opens after a failed read. The started edit is kept.
        expectNoOpeners();
        answers.pages.missing = async () => counted({ expenses: [target()] });
        const details = api.getExpenseDetail.mock.calls.length;
        retry();
        await settle();
        expect(api.getExpenseDetail).toHaveBeenCalledTimes(details + 1);
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
        await reopen();
        if (editing) expect(screen.getByLabelText("Expense name")).toHaveValue("Late dinner");
        await expectOneWrite();
      });

      it("keeps a failed list in doubt under every filter until it is confirmed again", async () => {
        const { opener, answers } = await openFiltered();
        openAction(opener);
        answers.pages.attention = fail;
        goTo(/^Need attention/);
        await settle();
        answers.pages.missing = fail;
        for (const filter of [/^Missing/, /^All/]) {
          goTo(filter);
          await settle();
          expect(behind("Try again")).toBeEnabled();
          expectNoOpeners();
          await expectBlocked();
        }
        const details = api.getExpenseDetail.mock.calls.length;
        retry();
        await settle();
        expect(api.getExpenseDetail).toHaveBeenCalledTimes(details + 1);
        await expectOneWrite();
      });

      it.each([
        ["lost permission", { permissions: { can_manage_expenses: false } }],
        ["a finalized settlement", { settlement: buildTripSettlement() }],
      ])("opens no dialog once a list page shows %s, until later reads allow it", async (_, change) => {
        const { opener, answers } = await openFiltered();
        answers.all = counted({ expenses: [target()] });
        openAction(opener);
        close();
        answers.pages.missing = async () => counted({ expenses: [target()], ...change });
        // The dashboard still allows it. First the automatic reread is on its way, then it has not helped.
        const reread = Promise.withResolvers<Dashboard>();
        let dashboards = 0;
        api.getExpensesDashboard.mockImplementation((_trip, params) => params?.filter
          ? answers.pages[params.filter]()
          : (dashboards += 1) === 2 ? reread.promise : Promise.resolve(answers.all));
        invalidate("expenses");
        await settle();
        expect(dashboards).toBe(2);
        expectNoOpeners();
        await act(async () => reread.resolve(answers.all));
        await settle();
        expectNoOpeners();
        retry();
        await settle();
        expectNoOpeners();
        goTo(/^All/);
        await settle();
        expectNoOpeners();
        expect(write).not.toHaveBeenCalled();

        goTo(/^Missing/);
        answers.pages.missing = async () => counted({ expenses: [target()] });
        await settle();
        retry();
        await settle();
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
        await reopen();
        if (editing) expect(screen.getByLabelText("Expense name")).toHaveValue("Late dinner");
        await expectOneWrite();
      });

      it("opens no dialog after the details failed, until a retry has loaded them", async () => {
        const { opener } = await openFiltered();
        openAction(opener);
        close();
        api.getExpenseDetail.mockRejectedValueOnce({ response: { status: 503 } });
        invalidate("expenses");
        await settle();
        expectNoOpeners();
        for (const fails of [true, false]) {
          const detail = Promise.withResolvers<Detail>();
          api.getExpenseDetail.mockReturnValueOnce(detail.promise);
          retry();
          await settle();
          expectNoOpeners();
          await act(async () => fails
            ? detail.reject({ response: { status: 503 } }) : detail.resolve(buildExpenseDetailResponse({ id })));
          if (fails) expectNoOpeners();
        }
        expect(write).not.toHaveBeenCalled();
        await reopen();
        if (editing) expect(screen.getByLabelText("Expense name")).toHaveValue("Late dinner");
        await expectOneWrite();
      });

      it("keeps the actions when only show more fails", async () => {
        const { answers } = await openFiltered();
        goTo(/^All/);
        answers.all = counted({ expenses: [target()], next_cursor: "c50" });
        invalidate("expenses");
        await settle();
        api.getExpensesDashboard.mockImplementation((_, params) => params?.cursor ? fail() : Promise.resolve(answers.all));
        fireEvent.click(screen.getByRole("button", { name: "Show more expenses" }));
        await settle();
        expect(screen.getByRole("alert")).toHaveTextContent("Could not load more expenses.");
        fireEvent.click(screen.getByRole("button", { name: action }));
        await expectOneWrite();
      });

      it("reads details again that were on their way when the list failed", async () => {
        const { opener, answers } = await openFiltered();
        openAction(opener);
        const page = Promise.withResolvers<Dashboard>();
        answers.pages.missing = () => page.promise;
        answers.all = counted({ expenses: [target()] });
        invalidate("expenses");
        await settle();
        const later = Promise.withResolvers<Dashboard>();
        const all = answers.all;
        api.getExpensesDashboard.mockImplementation((_, params) =>
          params?.filter ? answers.pages[params.filter]() : later.promise);
        invalidate("expenses");
        await settle();
        const details = api.getExpenseDetail.mock.calls.length;
        await act(async () => page.reject({ response: { status: 503 } }));
        answers.pages.missing = async () => counted({ expenses: [target()] });
        await act(async () => later.resolve(all));
        await settle();
        expect(api.getExpenseDetail).toHaveBeenCalledTimes(details + 1);
        await expectOneWrite();
      });

      it("waits until the list shows the version of the details", async () => {
        const { opener, answers } = await openFiltered();
        openAction(opener);
        close();
        // Only the details have version 2. One reread is tried, then the choice is with the person.
        api.getExpenseDetail.mockImplementation(async () => buildExpenseDetailResponse({ id, updated_at: newer }));
        const reads = api.getExpensesDashboard.mock.calls.length;
        invalidate("expenses");
        await settle();
        // The refresh reads the dashboard and the page. The reread does so once more, and then it stops.
        expect(api.getExpensesDashboard).toHaveBeenCalledTimes(reads + 4);
        await settle();
        expect(api.getExpensesDashboard).toHaveBeenCalledTimes(reads + 4);
        await reopen();
        await expectBlocked();
        close();
        expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
        answers.all = dashboard({ expenses: [target({ updated_at: newer })] });
        answers.pages.missing = async () => dashboard({ expenses: [target({ updated_at: newer })] });
        retry();
        await settle();
        await reopen();
        if (editing) return expectBlocked();
        await expectOneWrite(newer);
      });
    });

    it("stops after one automatic reread, retries on request and never writes while the reads disagree", async () => {
      const { opener, view } = await openDetails("filter=missing");
      let allowed = false;
      const reads = () => ({
        dashboard: api.getExpensesDashboard.mock.calls.filter(([, params]) => !params?.filter).length,
        list: api.getExpensesDashboard.mock.calls.filter(([, params]) => params?.filter).length,
        details: api.getExpenseDetail.mock.calls.length,
      });
      const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 60)); });
      async function readsDuring(change: () => void, expected: ReturnType<typeof reads>) {
        const before = reads();
        change();
        await waitFor(() => expect(reads().dashboard).toBe(before.dashboard + expected.dashboard));
        await settle();
        const after = reads();
        expect({
          dashboard: after.dashboard - before.dashboard, list: after.list - before.list, details: after.details - before.details,
        }).toEqual(expected);
      }
      api.getExpensesDashboard.mockImplementation(async (_trip, params) =>
        dashboard(params?.filter && !allowed ? { permissions: { can_manage_expenses: false } } : {}));

      // The dialog stays open throughout, over a page that opens no new one.
      openAction(opener);
      await readsDuring(() => invalidate("expenses"), { dashboard: 2, list: 2, details: 2 });
      await expectBlocked();
      expect(screen.getByText("Could not confirm the latest expenses.")).toBeInTheDocument();
      const retry = () => fireEvent.click(screen.getByRole("button", { name: "Try again", hidden: true }));
      await readsDuring(retry, { dashboard: 1, list: 1, details: 1 });
      await expectBlocked();

      // All uses the same dashboard, so it stays blocked as well.
      const selected = api.replace.mock.lastCall?.[0].split("?")[1];
      view.rerender(visit("expenses", selected));
      view.rerender(visit("expenses", "expense=expense-food"));
      await settle();
      await expectBlocked();
      view.rerender(visit("expenses", "expense=expense-food&filter=missing"));
      await settle();

      allowed = true;
      await readsDuring(retry, { dashboard: 1, list: 1, details: 1 });
      await expectWritesOnce();
    });

    it("reads the details again after a failed list, so a change during the wait still blocks", async () => {
      const { opener } = await openDetails();
      openAction(opener);
      api.getExpensesDashboard.mockRejectedValueOnce({ response: { status: 503 } });
      invalidate("expenses");
      const retry = await screen.findByRole("button", { name: "Try again" });
      const reads = api.getExpenseDetail.mock.calls.length;
      const detail = Promise.withResolvers<Detail>();
      api.getExpenseDetail.mockReturnValueOnce(detail.promise);
      fireEvent.click(retry);
      await waitFor(() => expect(api.getExpenseDetail).toHaveBeenCalledTimes(reads + 1));
      await expectBlocked();
      await act(async () => detail.resolve(buildExpenseDetailResponse({ locked: true })));
      if (editing) await expectBlocked();
      else expectClosed();
      expect(write).not.toHaveBeenCalled();
    });

    it.each([false, true])("waits for a filtered list to be read again (read fails: %s)", async (fails) => {
      const { opener } = await openDetails("filter=missing");
      const page = Promise.withResolvers<Dashboard>();
      api.getExpensesDashboard.mockImplementation((_, params) =>
        params?.filter === "missing" ? page.promise : Promise.resolve(dashboard()));
      const filtered = () => api.getExpensesDashboard.mock.calls.filter(([, params]) => params?.filter === "missing").length;
      const reads = filtered();
      invalidate("expenses");
      // The dashboard and the details have answered. Only the filtered rows are still old.
      await waitFor(() => expect(filtered()).toBe(reads + 1));
      await act(async () => {});
      openAction(opener);
      await expectBlocked();
      if (!fails) {
        await act(async () => page.resolve(dashboard()));
        return expectWritesOnce();
      }
      await act(async () => page.reject({ response: { status: 503 } }));
      await waitFor(() => expect(screen.queryByText(/^Checking for changes/)).toBeNull());
      await expectBlocked();
      // The list offers the retry. A started edit is still there afterwards.
      api.getExpensesDashboard.mockResolvedValue(dashboard());
      fireEvent.keyDown(screen.getByRole(editing ? "dialog" : "alertdialog"), { key: "Escape" });
      const detail = Promise.withResolvers<Detail>();
      api.getExpenseDetail.mockReturnValueOnce(detail.promise);
      const details = api.getExpenseDetail.mock.calls.length;
      fireEvent.click(await screen.findByRole("button", { name: /^(Retry|Try again)$/ }));
      await act(async () => {});
      expect(api.getExpenseDetail).toHaveBeenCalledTimes(details + 1);
      fireEvent.click(await screen.findByRole("button", { name: editing ? "Resume expense edit" : action }));
      if (editing) expect(screen.getByLabelText("Expense name")).toHaveValue("Late dinner");
      await expectBlocked();
      await act(async () => detail.resolve(buildExpenseDetailResponse()));
      await expectWritesOnce();
    });

    // A changed deletion closes. Otherwise the dialog stays, blocked, and an edit keeps its text.
    it.each([
      ["both have a newer version", { expenses: [buildExpenseListItem({ updated_at: newer })] }, { updated_at: newer }, "closes"],
      ["only the list has a newer version", { expenses: [buildExpenseListItem({ updated_at: newer })] }, {}, "blocks"],
      ["only the details have a newer version", {}, { updated_at: newer }, "closes"],
      ["the list loses permission", { permissions: { can_manage_expenses: false } }, {}, "closes"],
      ["the details lose permission", {}, { permissions: { can_manage_expenses: false } }, "closes"],
      ["the details are locked", {}, { locked: true }, "closes"],
      ["the settlement is finalized", { settlement: buildTripSettlement() }, {}, "closes"],
      ["the list read fails", { response: { status: 503 } }, {}, "blocks"],
      ["the details read fails", {}, { response: { status: 503 } }, "closes"],
      ["the expense was deleted", { expenses: [] }, { response: { status: 404 } }, "closes"],
    ])("never writes when %s", async (_, listChange, detailChange, deletion) => {
      const { list, detail } = await openWhileRefreshing();
      await act(async () => {
        if ("response" in listChange) list.reject(listChange);
        else list.resolve(dashboard(listChange));
        if ("response" in detailChange) detail.reject(detailChange);
        else detail.resolve(buildExpenseDetailResponse(detailChange));
      });
      await waitFor(() => expect(screen.queryByText(/^Checking for changes/)).toBeNull());
      if (!editing && deletion === "closes") return expectClosed();
      await waitFor(() => expect(screen.getByText(confirm)).toBeInTheDocument());
      expect(screen.getByText(confirm).closest("button")).toBeDisabled();
      if (editing) {
        fireEvent.submit(screen.getByLabelText("Expense name").closest("form")!);
        expect(screen.getByLabelText("Expense name")).toHaveValue("Late dinner");
        expect(screen.getByText(/^This expense (changed|can’t be saved now)/)).toBeInTheDocument();
      } else {
        fireEvent.click(screen.getByTestId("confirm-handler"));
      }
      await act(async () => {});
      expect(write).not.toHaveBeenCalled();
    });

    it.each(["COMPLETED", "CANCELLED"])("never writes once the trip is %s", async (status) => {
      const { list, detail } = await openWhileRefreshing();
      api.bffGetTrip.mockResolvedValue({ trip: { status }, members: [], my_membership: { role: "CAPTAIN" } });
      invalidate("trip");
      await waitFor(() => expect(api.bffGetTrip).toHaveBeenCalledTimes(2));
      await act(async () => {
        list.resolve(dashboard());
        detail.resolve(buildExpenseDetailResponse());
      });
      await waitFor(() => expect(screen.queryByText(/^Checking for changes/)).toBeNull());
      if (editing) await expectBlocked();
      else expectClosed();
    });

    it("never writes to either expense when another one is selected before a late answer", async () => {
      const rows = { expenses: [buildExpenseListItem(), other] };
      const { list, detail, view } = await openWhileRefreshing(rows);
      api.getExpenseDetail.mockResolvedValue(buildExpenseDetailResponse({ id: other.id, title: other.title }));
      // The router confirms the first selection, then the person goes back to the other expense.
      view.rerender(visit("expenses", api.replace.mock.lastCall?.[0].split("?")[1]));
      view.rerender(visit("expenses", `expense=${other.id}`));
      await waitFor(() => expect(api.getExpenseDetail.mock.lastCall?.[1]).toBe(other.id));
      await act(async () => {
        list.resolve(dashboard(rows));
        detail.resolve(buildExpenseDetailResponse());
      });
      await waitFor(() => expect(screen.queryByText(/^Checking for changes/)).toBeNull());
      if (editing) await expectBlocked();
      else expectClosed();
    });
  });

  it("reads the details for another session's change that a manual refresh takes over", async () => {
    onTestFinished(mockWideScreen());
    api.getExpensesDashboard.mockResolvedValue(buildExpenseDashboardResponse({
      permissions: { can_manage_expenses: true }, next_cursor: "more",
    }));
    render(visit("expenses"));
    fireEvent.click(await screen.findByRole("button", { name: "Open Dinner in Da Nang" }));
    const refresh = async () => {
      const button = screen.getByRole("button", { name: "Refresh proposals" });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await act(async () => { await new Promise((done) => setTimeout(done, 250)); });
    };
    await waitFor(() => expect(api.getExpenseDetail).toHaveBeenCalledOnce());
    await refresh();
    expect(api.getExpenseDetail).toHaveBeenCalledOnce();

    // Another session deleted the expense. The list has more pages, so only the details can tell.
    api.getExpenseDetail.mockRejectedValue({ response: { status: 404 } });
    invalidate("expenses");
    await refresh();
    expect(api.getExpenseDetail).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Delete expense" })).toBeNull();
  });

  it("does not bring back a discarded deletion after a failed refresh", async () => {
    onTestFinished(mockWideScreen());
    const manage = buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } });
    api.getExpensesDashboard.mockResolvedValue(manage);
    render(visit("expenses"));
    fireEvent.click(await screen.findByRole("button", { name: "Open Dinner in Da Nang" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete expense" }));
    api.getExpensesDashboard.mockRejectedValueOnce({ response: { status: 503 } });
    invalidate("expenses");
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: "Open Dinner in Da Nang" });
    await act(async () => {});
    expect(screen.queryByText("Confirm delete")).toBeNull();
    expect(api.deleteExpense).not.toHaveBeenCalled();
  });

  it("dismisses a stale delete confirmation after a failed detail refresh", async () => {
    const permissions = { can_manage_expenses: true };
    api.getExpensesDashboard.mockResolvedValue(buildExpenseDashboardResponse({ permissions }));
    render(visit("expenses"));
    const open = { name: "Open Dinner in Da Nang" };
    fireEvent.click(await screen.findByRole("button", open));
    fireEvent.click(await screen.findByRole("button", { name: "Delete expense" }));
    expect(screen.getByText("Confirm delete")).toBeVisible();
    api.getExpenseDetail.mockRejectedValueOnce({ response: { status: 503 } });
    invalidate("expenses");
    await waitFor(() => expect(screen.queryByText("Confirm delete")).toBeNull());
    if (screen.queryByText("Try again")) fireEvent.click(screen.getByText("Try again"));
    else fireEvent.click(await screen.findByRole("button", open));
    expect(await screen.findByRole("button", { name: "Delete expense" })).toBeEnabled();
    expect(api.getExpenseDetail).toHaveBeenCalledTimes(3);
  });

  it("blocks only a changed contribution while keeping the new draft visible", async () => {
    await editContribution();
    const input = screen.getByLabelText("Amount Linh Tran contributed");
    fireEvent.change(input, { target: { value: "45" } });
    for (const index of [0, 1]) {
      const detail = buildExpenseDetailResponse();
      detail.participants[index].contributed_amount = "123";
      api.getExpenseDetail.mockResolvedValueOnce(detail);
      invalidate("expenses");
      await waitFor(() => expect(api.getExpenseDetail).toHaveBeenCalledTimes(index + 2));
      const save = screen.getByRole("button", { name: "Save contribution for Linh Tran" });
      // The editor stays locked while the detail read is in flight. Assert the settled state.
      if (index === 0) await waitFor(() => expect(save).toBeEnabled());
      else {
        await screen.findByText(/This contribution changed/);
        expect(save).toBeDisabled();
      }
    }
    expect(screen.getByText(/This contribution changed/)).toBeVisible();
    expect(input).toHaveValue("45");
  });

  it.each(["retry", "discard"])("handles a failed live detail read and %s", async (choice) => {
    await editContribution();
    const label = "Amount Linh Tran contributed";
    fireEvent.change(screen.getByLabelText(label), { target: { value: "45" } });
    api.getExpenseDetail.mockRejectedValueOnce({ response: { status: 503 } });
    invalidate("expenses");
    if (choice === "discard") {
      fireEvent.click(await screen.findByText("Discard changes"));
      fireEvent.click(await screen.findByRole("button", { name: "Open Dinner in Da Nang" }));
      await screen.findByRole("button", { name: "Edit contribution for Linh Tran" });
      expect(screen.queryByLabelText(label)).toBeNull();
      return;
    }
    fireEvent.click(await screen.findByText("Try again"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save contribution for Linh Tran" })).toBeEnabled());
    expect(screen.getByLabelText(label)).toHaveValue("45");
  });

  it("preserves an open draft through a burst, rechecks rights, then clears private UI on denial", async () => {
    api.getExpensesDashboard.mockResolvedValue(buildExpenseDashboardResponse({
      permissions: { can_manage_expenses: true },
    }));
    render(visit("expenses"));
    fireEvent.click(await screen.findByText("Add expense"));
    fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Museum" } });
    const emit = (type: string) => api.on.mock.calls.find(([event]) => event === type)?.[1]({
      type, trip_id: "trip", domain: "expenses",
    });
    api.getExpensesDashboard.mockResolvedValueOnce(buildExpenseDashboardResponse({
      permissions: { can_manage_expenses: false },
    }));
    act(() => {
      emit("trip.invalidated");
      emit("trip.invalidated");
    });
    await waitFor(() => expect(api.getExpensesDashboard).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText("Expense name")).toHaveValue("Museum");
    expect(screen.queryByText("Add expense", { selector: "button" })).toBeNull();
    expect(screen.getByRole("button", { name: "Create expense" })).toBeDisabled();
    act(() => emit("trip.denied"));
    expect(screen.queryByDisplayValue("Museum")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Trip access lost");
  });

  it("expires inactive snapshots after one minute", async () => {
    const { rerender } = render(visit("timeline"));
    await screen.findByText("Day 1");
    rerender(visit("expenses"));
    await screen.findByText("I sent it");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_001);
    try {
      api.bffGetTimeline.mockReturnValueOnce(new Promise(() => {}));
      rerender(visit("timeline"));
      expect(screen.getByTestId("timeline-skeleton")).toBeVisible();
    } finally {
      clock.mockRestore();
    }
  });
});
