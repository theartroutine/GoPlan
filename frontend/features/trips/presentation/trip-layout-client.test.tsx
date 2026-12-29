import { StrictMode, Suspense, use } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { TripLayoutClient } from "./trip-layout-client";
import { TimelineTab } from "./timeline-tab";
import { ExpensesTab } from "./expenses-tab";
import { ExpenseReportPage } from "./expense-report-page";
import { OverviewBudgetCard } from "./overview-budget-card";
import { useTripContext } from "./trip-context";
import { useTripDrafts } from "./trip-drafts";
import { buildTimelineResponse, buildTimelineSection } from "./timeline-test-helpers";
import * as expenseReport from "../domain/expense-report";
import { buildExpenseDashboardResponse, buildExpenseParticipantContribution, buildTripSettlement } from "./expenses-test-helpers";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  download: vi.fn(),
  send: vi.fn(),
  on: vi.fn().mockReturnValue(() => {}),
  getStatus: () => mocks.socket,
  socket: "connected",
  listeners: new Set<(status: string) => void>(),
  onStatusChange(callback: (status: string) => void) {
    mocks.listeners.add(callback);
    return () => { mocks.listeners.delete(callback); };
  },
  viewer: "alice",
  path: "",
}));
vi.mock("@/shared/http/bff-client", () => ({ bff: { get: mocks.get } }));
vi.mock("../infrastructure/download-file", () => ({ triggerBrowserDownload: mocks.download }));
vi.mock("@/features/notifications/presentation/notification-bell", () => ({ NotificationBell: () => null }));
vi.mock("@/features/realtime/infrastructure/ws-manager", () => ({ wsManager: mocks }));
vi.mock("@/features/auth/application/auth-context", () => ({
  useAuth: () => ({ user: { id: mocks.viewer } }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => mocks.path,
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

function setSocketStatus(status: string) {
  mocks.socket = status;
  for (const listener of mocks.listeners) listener(status);
}

// Deliver to the most recent listener. Strict Mode leaves an abandoned one behind.
function emit(type: string, data: Record<string, unknown>) {
  const listener = mocks.on.mock.calls.findLast(([event]) => event === type)?.[1];
  if (!listener) throw Error(`Missing ${type} listener`);
  listener({ type, ...data });
}

function page(tab: string, tripId = "one") {
  mocks.path = `/trips/${tripId}/${tab}`;
  return (
    <StrictMode>
      <TripLayoutClient tripId={tripId}>
        {tab === "timeline" ? <TimelineTab /> : tab === "expenses" ? <ExpensesTab /> : null}
        {tab === "overview" && <OverviewBudgetCard tripId={tripId} memberCount={2} canEdit={false} />}
        {tab === "expenses/report" && <ExpenseReportPage />}
      </TripLayoutClient>
    </StrictMode>
  );
}

function DraftProbe() {
  const drafts = useTripDrafts();
  const start = () => drafts.set("poll", { requestId: "r", question: "Private question", choices: [] });
  return <button type="button" onClick={start}>{drafts.has("poll") ? "Resume poll" : "New poll"}</button>;
}

function RoleProbe({ onRender, captainCode }: { onRender: (role?: string) => void; captainCode?: Promise<string> }) {
  const role = useTripContext().data?.my_membership.role;
  if (role === "CAPTAIN" && captainCode) use(captainCode);
  onRender(role);
  return <p>Private page</p>;
}

function HeldPage({ until }: { until?: Promise<string> }) {
  if (until) use(until);
  return <p>Private page</p>;
}

const detail = { trip: { status: "PLANNING" }, my_membership: { role: "MEMBER" }, members: [] };
const timeline = buildTimelineResponse({ sections: [buildTimelineSection({ label: "Private day" })] });
const expenses = buildExpenseDashboardResponse({ expenses: [] });

function requests() {
  const pending: {
    path: string;
    signal: AbortSignal;
    respond: (data: unknown) => void;
    fail: (status: number, retryAfter?: string, data?: unknown) => void;
  }[] = [];
  mocks.get.mockImplementation((path: string, { signal }: { signal: AbortSignal }) =>
    new Promise((resolve, reject) => {
      pending.push({
        path, signal,
        respond: (data) => resolve({ data }),
        fail: (status, retryAfter, data) => reject({ response: { status, data, headers: { "retry-after": retryAfter } } }),
      });
    }),
  );
  return pending;
}

describe("authenticated trip entry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.viewer = "alice";
    mocks.socket = "connected";
  });

  it.each([
    ["timeline", timeline, "Private day"],
    ["expenses", expenses, "No expenses yet"],
    ["expenses/report", { ...expenses, people: [] }, /No expenses to report/],
  ] as const)("starts only %s with detail and consumes the early response once", async (tab, data, text) => {
    const pending = requests();
    render(page(tab));
    await waitFor(() => expect(pending.map((r) => r.path)).toEqual([
      "/api/trips/one", `/api/trips/one/${tab}`,
    ]));
    await act(async () => pending[1].respond(data));
    expect(screen.queryByText(text)).toBeNull();
    expect(pending).toHaveLength(2);
    await act(async () => pending[0].respond(detail));
    expect(await screen.findByText(text)).toBeVisible();
    expect(pending.map((r) => r.path)).toEqual([
      "/api/trips/one", `/api/trips/one/${tab}`,
      ...(tab === "expenses" ? ["/api/trips/one/expense-proposals"] : []),
    ]);
  });

  it("reuses traveler shares on toggle but updates the open report after subscribing", async () => {
    const share = vi.spyOn(expenseReport, "sharePercent");
    onTestFinished(() => { share.mockRestore(); });
    const pending = requests();
    const person = { ...buildExpenseParticipantContribution(), former: false, surplus_held: "0", net_amount: "-300000" };
    const report = { ...buildExpenseDashboardResponse(), people: [person] };
    render(page("expenses/report"));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {
      pending[0].respond(detail);
      pending[1].respond(report);
    });
    expect(screen.getByText("50%")).toBeVisible();
    expect(share).toHaveBeenCalled();
    share.mockClear();

    fireEvent.click(screen.getByText("Included expenses (1)"));
    expect(await screen.findByText(report.expenses[0].title)).toBeVisible();
    expect(share).not.toHaveBeenCalled();

    act(() => emit("trip.subscribed", { trip_id: "one" }));
    await waitFor(() => expect(pending[2]?.path).toBe("/api/trips/one/expenses/report"));
    await act(async () => pending[2].respond({
      ...report, people: [{ ...person, share_amount: "300000", net_amount: "0" }], settlement: buildTripSettlement(),
    }));
    expect(screen.getByText("25%")).toBeVisible();
    expect(screen.getByText(/0 of 1 received/)).toBeVisible();
    expect(screen.getByText(report.expenses[0].title)).toBeVisible();

    share.mockClear();
    fireEvent.click(screen.getByText("Included expenses (1)"));
    await waitFor(() => expect(screen.queryByText(report.expenses[0].title)).toBeNull());
    expect(share).not.toHaveBeenCalled();
  });

  it("exports only a freshly authorized report, never a preview or a superseded response", async () => {
    const pending = requests();
    const report = { ...buildExpenseDashboardResponse(), people: [] };
    const view = render(page("expenses/report"));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {
      pending[0].respond(detail);
      pending[1].respond(report);
    });
    const download = () => screen.getByRole("button", { name: "Download CSV" });
    expect(download()).toBeEnabled();
    view.rerender(page("members"));
    view.rerender(page("expenses/report"));
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(download()).toBeDisabled();
    expect(screen.queryByText("By traveler")).toBeNull();
    await act(async () => pending[2].respond(report));
    fireEvent.click(download());
    await waitFor(() => expect(pending).toHaveLength(4));
    expect(mocks.download).not.toHaveBeenCalled();
    view.rerender(page("members"));
    expect(pending[3].signal.aborted).toBe(true);
    await act(async () => pending[3].respond(report));
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it("starts Overview spending with detail but shares the result only after membership is confirmed", async () => {
    const pending = requests();
    render(page("overview"));
    await waitFor(() => expect(pending.map((r) => r.path)).toEqual([
      "/api/trips/one", "/api/trips/one/expenses",
    ]));
    await act(async () => pending[1].respond(expenses));
    expect(screen.queryByText("Spent (VND)")).toBeNull();
    await act(async () => pending[0].respond(detail));
    expect(await screen.findByText("Spent (VND)")).toBeVisible();
    expect(pending).toHaveLength(2);
  });

  it("waits out the spending limit across tab switches, then rechecks once without revealing stale data", async () => {
    const pending = requests();
    const view = render(page("overview"));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {
      pending[0].respond(detail);
      pending[1].respond(expenses);
    });
    expect(await screen.findByText("Spent (VND)")).toBeVisible();
    vi.useFakeTimers();
    try {
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      await act(async () => vi.advanceTimersByTimeAsync(220));
      const spending = () => pending.filter((r) => r.path.endsWith("/expenses"));
      expect(spending()).toHaveLength(2);
      await act(async () => spending()[1].fail(429, "13"));
      expect(screen.queryByText("Spent (VND)")).toBeNull();
      expect(screen.queryByText("Retry spending")).toBeNull();
      expect(screen.getByText(/Spending will refresh/)).toBeVisible();
      view.rerender(page("members"));
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      view.rerender(page("overview"));
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      await act(async () => vi.advanceTimersByTimeAsync(7999));
      expect(spending()).toHaveLength(2);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(spending()).toHaveLength(3);
      await act(async () => spending()[2].respond(expenses));
      expect(screen.getByText("Spent (VND)")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it("replaces only the requested GET during navigation and aborts it on exit", async () => {
    const pending = requests();
    const view = render(page("timeline"));
    await waitFor(() => expect(pending).toHaveLength(2));
    view.rerender(page("expenses"));
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[1].signal.aborted).toBe(true);
    expect(pending[2].path).toBe("/api/trips/one/expenses");
    await act(async () => pending[0].respond(detail));
    expect(pending).toHaveLength(3);
    view.rerender(page("members"));
    expect(pending[2].signal.aborted).toBe(true);
    view.rerender(page("timeline"));
    await waitFor(() => expect(pending).toHaveLength(4));
    expect(pending[3].path).toBe("/api/trips/one/timeline");
    await act(async () => pending[1].respond(timeline));
    expect(screen.queryByText("Private day")).toBeNull();
    await act(async () => pending[3].respond(timeline));
    expect(await screen.findByText("Private day")).toBeVisible();
  });

  it.each([403, 404])("discards early data on a %i detail response", async (status) => {
    const pending = requests();
    render(page("timeline"));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1].respond(timeline));
    await act(async () => pending[0].fail(status));
    expect(screen.getByText(/not a member/)).toBeVisible();
    expect(pending[1].signal.aborted).toBe(true);
    expect(screen.queryByText("Private day")).toBeNull();
    expect(pending).toHaveLength(2);
  });

  it("delivers an early tab failure once and fetches again on retry", async () => {
    const pending = requests();
    render(page("expenses"));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1].fail(500));
    await act(async () => pending[0].respond(detail));
    expect(pending).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[2].path).toBe("/api/trips/one/expenses");
    await act(async () => pending[2].respond(expenses));
    expect(await screen.findByText("No expenses yet")).toBeVisible();
  });

  it("isolates viewer and trip changes even when old requests resolve late", async () => {
    const pending = requests();
    const view = render(page("timeline"));
    await waitFor(() => expect(pending).toHaveLength(2));
    mocks.viewer = "bob";
    view.rerender(page("timeline"));
    await waitFor(() => expect(pending).toHaveLength(4));
    view.rerender(page("timeline", "two"));
    await waitFor(() => expect(pending).toHaveLength(6));
    expect(pending.slice(0, 4).every((r) => r.signal.aborted)).toBe(true);
    expect(pending[5].path).toBe("/api/trips/two/timeline");
    await act(async () => {
      pending[0].respond(detail);
      pending[1].respond(timeline);
      pending[2].respond(detail);
      pending[3].respond(timeline);
      pending[4].respond(detail);
    });
    expect(screen.queryByText("Private day")).toBeNull();
    expect(pending).toHaveLength(6);
    await act(async () => pending[5].respond(timeline));
    expect(await screen.findByText("Private day")).toBeVisible();
  });

  it("starts both cold reads once the socket can receive handoffs", async () => {
    mocks.socket = "connecting";
    const pending = requests();
    render(page("timeline"));
    await act(async () => {});
    expect(pending).toHaveLength(0);
    await act(async () => setSocketStatus("connected"));
    expect(pending.map((r) => r.path)).toEqual(["/api/trips/one", "/api/trips/one/timeline"]);
  });

  it("opens without a socket, then rechecks the role on a late first connection", async () => {
    vi.useFakeTimers();
    try {
      mocks.socket = "connecting";
      const pending = requests();
      render(page("members"));
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      expect(pending).toHaveLength(1);
      await act(async () => pending[0].respond(detail));
      await act(async () => setSocketStatus("connected"));
      expect(pending[1].path).toBe("/api/trips/one");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a mounted editor through a transient trip refresh and clears it on denial", async () => {
    const pending = requests();
    mocks.path = "/trips/one/edit";
    render(<TripLayoutClient tripId="one"><input aria-label="Draft" /></TripLayoutClient>);
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0].respond(detail));
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "Unsent" } });
    const hint = mocks.on.mock.calls.find(([event]) => event === "trip.invalidated")?.[1];
    act(() => {
      for (let i = 0; i < 20; i++) hint({ trip_id: "one", domain: "trip" });
    });
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1].fail(503));
    fireEvent.click(await screen.findByText("Try again"));
    expect(screen.getByRole("alertdialog")).toBeVisible();
    await act(async () => pending[2].respond(detail));
    expect(screen.getByLabelText("Draft")).toHaveValue("Unsent");
    act(() => hint({ trip_id: "one", domain: "trip" }));
    await waitFor(() => expect(pending).toHaveLength(4));
    await act(async () => pending[3].fail(404));
    expect(screen.queryByDisplayValue("Unsent")).toBeNull();
    expect(screen.getByText(/not a member/)).toBeVisible();
  });

  it("drops unsent drafts when the role changes or another trip opens", async () => {
    const pending = requests();
    mocks.path = "/trips/one/polls";
    const view = render(<TripLayoutClient tripId="one"><DraftProbe /></TripLayoutClient>);
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0].respond(detail));
    fireEvent.click(await screen.findByText("New poll"));
    expect(screen.getByText("Resume poll")).toBeVisible();
    act(() => {
      setSocketStatus("connecting");
      setSocketStatus("connected");
    });
    await act(async () => pending[1].respond(detail));
    expect(screen.getByText("Resume poll")).toBeVisible();
    act(() => {
      setSocketStatus("connecting");
      setSocketStatus("connected");
    });
    await act(async () => pending[2].respond({ ...detail, my_membership: { role: "CAPTAIN" } }));
    expect(await screen.findByText("New poll")).toBeVisible();

    fireEvent.click(screen.getByText("New poll"));
    mocks.path = "/trips/two/polls";
    view.rerender(<TripLayoutClient tripId="two"><DraftProbe /></TripLayoutClient>);
    await waitFor(() => expect(pending).toHaveLength(4));
    await act(async () => pending[3].respond(detail));
    expect(await screen.findByText("New poll")).toBeVisible();
  });

  it("clears privileged tab data when a reconnect reveals a missed handoff", async () => {
    const pending = requests();
    render(page("timeline"));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {
      pending[0].respond({ ...detail, my_membership: { role: "CAPTAIN" }, members: [{ role: "CAPTAIN", membership_id: "old" }] });
      pending[1].respond(timeline);
    });
    expect(await screen.findByText("Private day")).toBeVisible();
    expect(pending).toHaveLength(2);
    act(() => {
      setSocketStatus("connecting");
      setSocketStatus("connected");
    });
    await act(async () => pending[2].respond({ ...detail, members: [{ role: "CAPTAIN", membership_id: "new" }] }));
    expect(screen.queryByText("Private day")).toBeNull();
    expect(pending[3].path).toBe("/api/trips/one/timeline");
  });

  it("subscribes beside the detail read and repeats only what started before the acknowledgement", async () => {
    vi.useFakeTimers();
    try {
      const pending = requests();
      const view = render(page("timeline"));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(pending.map((r) => r.path)).toEqual(["/api/trips/one", "/api/trips/one/timeline"]);
      expect(mocks.send.mock.calls).toEqual([[{ type: "trip.subscribe", trip_id: "one" }]]);
      act(() => emit("trip.subscribed", { trip_id: "one" }));
      expect(pending.every((r) => !r.signal.aborted)).toBe(true);
      await act(async () => {
        pending[1].respond(timeline);
        pending[0].respond(detail);
      });
      // Show the authorized result without waiting for the second read.
      expect(screen.getByText("Private day")).toBeVisible();
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(pending.slice(2).map((r) => r.path)).toEqual(["/api/trips/one/timeline", "/api/trips/one"]);
      await act(async () => {
        pending[2].respond(buildTimelineResponse({ sections: [buildTimelineSection({ label: "Changed day" })] }));
        pending[3].respond(detail);
      });
      expect(screen.getByText("Changed day")).toBeVisible();

      view.rerender(page("expenses"));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      await act(async () => pending[4].respond(expenses));
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(pending.filter((r) => r.path.endsWith("/expenses"))).toHaveLength(1);
      expect(mocks.send).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps one subscription through a foreground refresh and reads each part once", async () => {
    vi.useFakeTimers();
    try {
      const pending = requests();
      render(page("timeline"));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      act(() => emit("trip.subscribed", { trip_id: "one" }));
      await act(async () => pending.forEach((r) => r.respond(r.path.endsWith("one") ? detail : timeline)));
      await act(async () => vi.advanceTimersByTimeAsync(200));
      await act(async () => pending.slice(2).forEach((r) => r.respond(r.path.endsWith("one") ? detail : timeline)));
      const settled = pending.length;

      act(() => emit("trip.captain_changed", { trip_id: "one" }));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      await act(async () => pending[settled].respond({ ...detail, my_membership: { role: "CAPTAIN" } }));
      await act(async () => pending[settled + 1].respond(timeline));
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(pending.slice(settled).map((r) => r.path)).toEqual(["/api/trips/one", "/api/trips/one/timeline"]);
      expect(mocks.send.mock.calls).toEqual([[{ type: "trip.subscribe", trip_id: "one" }]]);

      // A change that lands during a foreground read is read again, not dropped.
      act(() => emit("trip.captain_changed", { trip_id: "one" }));
      act(() => emit("trip.invalidated", { trip_id: "one", domain: "trip" }));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(pending[settled + 2].signal.aborted).toBe(false);
      await act(async () => pending[settled + 2].respond(detail));
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(pending.slice(settled + 2).filter((r) => r.path === "/api/trips/one")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not open the trip from a success that started before the subscription was denied", async () => {
    const pending = requests();
    render(page("timeline"));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1].respond(timeline));
    await act(async () => emit("trip.denied", { trip_id: "one" }));
    expect(pending[0].signal.aborted).toBe(true);
    expect(pending).toHaveLength(3);
    await act(async () => pending[0].respond(detail));
    expect(screen.queryByText("Private day")).toBeNull();
    await act(async () => pending[2].fail(404));
    expect(screen.getByText(/not a member/)).toBeVisible();
    expect(pending).toHaveLength(3);
  });

  // The response has arrived, but React has not mounted the page that listens for events.
  it.each([
    ["trip.subscribed", {}],
    ["trip.invalidated", { domain: "trip" }],
  ])("reads detail again when %s arrives before the page mounts", async (type, data) => {
    vi.useFakeTimers();
    try {
      const pending = requests();
      render(page("members"));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      await act(async () => {
        pending[0].respond(detail);
        await vi.advanceTimersByTimeAsync(0);
        expect(screen.queryByRole("navigation", { name: "Trip" })).toBeNull();
        emit(type, { trip_id: "one", ...data });
      });
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(pending.filter((r) => r.path === "/api/trips/one")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])("asks the server again when denied before the page mounts (page still loading: %s)", async (suspended) => {
    vi.useFakeTimers();
    try {
      const pending = requests();
      const code = Promise.withResolvers<string>();
      mocks.path = "/trips/one/members";
      render(<Suspense><TripLayoutClient tripId="one"><HeldPage until={suspended ? code.promise : undefined} /></TripLayoutClient></Suspense>);
      await act(async () => vi.advanceTimersByTimeAsync(0));
      if (suspended) await act(async () => pending[0].respond(detail));
      await act(async () => {
        if (!suspended) pending[0].respond(detail);
        await vi.advanceTimersByTimeAsync(0);
        emit("trip.denied", { trip_id: "one" });
      });
      await act(async () => code.resolve(""));
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(screen.queryByText("Private page")).toBeNull();
      expect(pending).toHaveLength(2);
      await act(async () => pending[1].fail(404));
      expect(screen.getByText(/not a member/)).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it("subscribes again when a denied traveler turns out to have rejoined", async () => {
    const pending = requests();
    render(page("members"));
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => emit("trip.denied", { trip_id: "one" }));
    mocks.send.mockClear();
    await act(async () => pending[1].respond(detail));
    expect(mocks.send).toHaveBeenLastCalledWith({ type: "trip.subscribe", trip_id: "one" });
    await act(async () => emit("trip.denied", { trip_id: "one" }));
    expect(screen.getByText(/Trip access lost/)).toBeVisible();
  });

  it.each(["before", "after"])("never mounts an older role change that arrives %s the denial", async (order) => {
    vi.useFakeTimers();
    try {
      const pending = requests();
      const mounted = vi.fn();
      mocks.path = "/trips/one/members";
      render(<TripLayoutClient tripId="one"><RoleProbe onRender={mounted} /></TripLayoutClient>);
      await act(async () => vi.advanceTimersByTimeAsync(0));
      await act(async () => pending[0].respond(detail));
      act(() => {
        setSocketStatus("connecting");
        setSocketStatus("connected");
      });
      const promoted = { ...detail, my_membership: { role: "CAPTAIN" } };
      await act(async () => {
        // React has not committed the new role yet when the denial arrives.
        if (order === "before") {
          pending[1].respond(promoted);
          await vi.advanceTimersByTimeAsync(0);
        }
        emit("trip.denied", { trip_id: "one" });
      });
      if (order === "after") {
        expect(pending[1].signal.aborted).toBe(true);
        await act(async () => pending[1].respond(promoted));
        await act(async () => vi.advanceTimersByTimeAsync(1000));
        expect(screen.getByText(/Trip access lost/)).toBeVisible();
      }
      expect(mounted.mock.calls.flat()).not.toContain("CAPTAIN");
      if (order === "before") {
        // Only a read that started after the denial can open the trip again.
        expect(pending).toHaveLength(3);
        await act(async () => pending[2].respond(promoted));
        expect(mounted).toHaveBeenLastCalledWith("CAPTAIN");
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("cannot reopen a denied trip from the retry shown after a temporary sign-in failure", async () => {
    const pending = requests();
    render(page("timeline"));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[0].respond(detail));
    await act(async () => pending[1].fail(401, undefined, { code: "refresh_auth_soft_failed" }));
    expect(screen.getByText("Could not verify trip access.")).toBeVisible();
    await act(async () => emit("trip.denied", { trip_id: "one" }));
    expect(screen.getByText(/Trip access lost/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("keeps a lost trip closed when a temporary sign-in failure lands afterwards", async () => {
    const pending = requests();
    render(page("timeline"));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[0].respond({ ...detail, my_membership: { role: "MEMBER", status: "ACTIVE" } }));
    await act(async () => {
      pending.findLast((r) => r.path.endsWith("/attention"))!.fail(404);
      // Deliver both failures before React unmounts the tab that reports the second.
      pending[1].fail(401, undefined, { code: "refresh_auth_soft_failed" });
      await new Promise((resolve) => setTimeout(resolve));
    });
    expect(screen.getByText(/Trip access lost/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("never mounts an older role change that was still loading when a later read failed", async () => {
    const pending = requests();
    const mounted = vi.fn();
    const code = Promise.withResolvers<string>();
    const promoted = { ...detail, my_membership: { role: "CAPTAIN" } };
    mocks.path = "/trips/one/members";
    render(<Suspense><TripLayoutClient tripId="one"><RoleProbe onRender={mounted} captainCode={code.promise} /></TripLayoutClient></Suspense>);
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0].respond(detail));
    const reconnect = () => act(async () => {
      setSocketStatus("connecting");
      setSocketStatus("connected");
    });
    await reconnect();
    await act(async () => pending[1].respond(promoted));
    await reconnect();
    await act(async () => pending[2].fail(429));
    await act(async () => emit("trip.denied", { trip_id: "one" }));
    await act(async () => code.resolve(""));
    expect(mounted.mock.calls.flat()).not.toContain("CAPTAIN");
    expect(screen.queryByText("Private page")).toBeNull();
  });

  it("rechecks removal during entry without reviving the earlier successful requests", async () => {
    const pending = requests();
    render(page("timeline"));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => emit("notification", {
      event: "created",
      notification: { notification_type: "TRIP_MEMBER_REMOVED", payload: { trip_id: "one" } },
    }));
    expect(pending.map((r) => r.path)).toEqual([
      "/api/trips/one", "/api/trips/one/timeline", "/api/trips/one",
    ]);
    expect(pending[0].signal.aborted && pending[1].signal.aborted).toBe(true);
    await act(async () => pending[2].fail(404));
    await act(async () => {
      pending[0].respond(detail);
      pending[1].respond(timeline);
    });
    expect(screen.getByText(/not a member/)).toBeVisible();
    expect(screen.queryByText("Private day")).toBeNull();
  });
});
