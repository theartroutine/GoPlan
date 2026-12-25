import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { nextReadOrder } from "@/features/trips/application/trip-tab-read";
import type { ExpenseDashboardResponse, ExpenseListFilter } from "@/features/trips/domain/expenses-types";
import {
  buildExpenseDashboardResponse,
  buildExpenseListItem,
  buildTripSettlement,
} from "@/features/trips/presentation/expenses-test-helpers";

const api = vi.hoisted(() => ({ getExpensesDashboard: vi.fn(), checkAccess: vi.fn() }));
vi.mock("@/features/trips/infrastructure/expenses-api", () => ({ getExpensesDashboard: api.getExpensesDashboard }));
vi.mock("@/features/trips/presentation/trip-previews", () => ({ useTripListAccessCheck: () => api.checkAccess }));

import { useExpenseList } from "@/features/trips/presentation/use-expense-list";

const rows = (from: number, count: number) => Array.from({ length: count }, (_, index) => buildExpenseListItem({
  id: `expense-${from + index}`, title: `Bill ${from + index}`, status: "FUNDED",
}));

type Props = {
  dashboard: ExpenseDashboardResponse | null;
  readAt?: number;
  reading?: boolean;
  filter?: ExpenseListFilter;
  query?: string;
  paused?: boolean;
};
const onOutdated = vi.fn();

/** Each new object comes from a later read. Pass `readAt` for a later read that found nothing new. */
const reads = new WeakMap<ExpenseDashboardResponse, number>();
function readOf(dashboard: ExpenseDashboardResponse | null) {
  if (dashboard && !reads.has(dashboard)) reads.set(dashboard, nextReadOrder());
  return dashboard ? reads.get(dashboard) : undefined;
}

function renderList(initial: Props) {
  return renderHook(
    ({ dashboard, readAt = readOf(dashboard), reading = false, filter = "all", query = "", paused }: Props) =>
      useExpenseList({
        tripId: "trip-1", dashboard, readAt, reading, filter, query, paused, onPage: () => {}, onOutdated,
      }),
    { initialProps: initial },
  );
}

describe("useExpenseList", () => {
  beforeEach(() => {
    api.getExpensesDashboard.mockReset();
    api.checkAccess.mockReset();
    onOutdated.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("uses the dashboard page without another read", () => {
    const dashboard = buildExpenseDashboardResponse({ expenses: rows(0, 3) });
    const { result } = renderList({ dashboard });

    expect(result.current.rows).toBe(dashboard.expenses);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.updating).toBe(false);
    expect(api.getExpensesDashboard).not.toHaveBeenCalled();
  });

  it.each([
    ["matches the dashboard", {}, 0],
    ["shows lost permission", { permissions: { can_manage_expenses: false } }, 1],
    ["shows a finalized settlement", { settlement: buildTripSettlement() }, 1],
    ["shows a newer version of a row", { expenses: [buildExpenseListItem({ id: "expense-0", updated_at: "2027-01-01T00:00:00Z" })] }, 1],
  ])("reports an outdated dashboard only when a later page %s", async (_, change, calls) => {
    const manage = { permissions: { can_manage_expenses: true } };
    const dashboard = buildExpenseDashboardResponse({ ...manage, expenses: rows(0, 50), next_cursor: "c50" });
    api.getExpensesDashboard.mockResolvedValue(
      buildExpenseDashboardResponse({ ...manage, expenses: rows(50, 10), ...change }),
    );
    const { result, rerender } = renderList({ dashboard });
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.loadingMore).toBe(false));
    expect(onOutdated).toHaveBeenCalledTimes(calls);
    // A row window that belongs to an outdated dashboard never counts as current, also under All.
    expect(result.current.updating).toBe(calls > 0);
    rerender({ dashboard, filter: "missing" });
    await act(async () => {});
    rerender({ dashboard });
    expect(result.current.updating).toBe(calls > 0);
    expect(onOutdated).toHaveBeenCalledTimes(calls);
  });

  it("reads nothing more for an unchanged dashboard, unless the rows are in doubt", async () => {
    const dashboard = buildExpenseDashboardResponse({ expenses: rows(0, 3) });
    const page = buildExpenseDashboardResponse({ expenses: rows(0, 3) });
    api.getExpensesDashboard.mockResolvedValue(page);
    const { result, rerender } = renderList({ dashboard, filter: "missing" });
    await waitFor(() => expect(result.current.updating).toBe(false));
    rerender({ dashboard, readAt: nextReadOrder(), filter: "missing" });
    await act(async () => {});
    expect(api.getExpensesDashboard).toHaveBeenCalledTimes(1);

    api.getExpensesDashboard.mockRejectedValue(new Error("offline"));
    rerender({ dashboard, filter: "attention" });
    await waitFor(() => expect(result.current.error).toBe("Could not load these expenses."));
    for (const calls of [3, 4]) {
      act(() => result.current.retry());
      rerender({ dashboard, reading: true, filter: "attention" });
      expect(result.current.error).toBeNull();
      rerender({ dashboard, readAt: nextReadOrder(), filter: "attention" });
      await waitFor(() => expect(result.current.error).toBe("Could not load these expenses."));
      expect(api.getExpensesDashboard).toHaveBeenCalledTimes(calls);
    }
    expect(onOutdated).toHaveBeenCalledTimes(2);

    api.getExpensesDashboard.mockResolvedValue(page);
    rerender({ dashboard, readAt: nextReadOrder(), filter: "attention" });
    await waitFor(() => expect(result.current.updating).toBe(false));
    expect(result.current.error).toBeNull();
    expect(api.getExpensesDashboard).toHaveBeenCalledTimes(5);
  });

  it("keeps the rows current when only show more fails, and its retry reads just that page", async () => {
    const dashboard = buildExpenseDashboardResponse({ expenses: rows(0, 50), next_cursor: "c50" });
    api.getExpensesDashboard.mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(buildExpenseDashboardResponse({ expenses: rows(50, 1) }));
    const { result } = renderList({ dashboard });
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.error).toBe("Could not load more expenses."));
    expect(result.current.updating).toBe(false);
    expect(result.current.doubtedAt).toBe(0);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.rows).toHaveLength(51));
    expect(result.current.error).toBeNull();
    expect(onOutdated).not.toHaveBeenCalled();
  });

  it("allows no action after a failure or a page that forbids writing, but does after a mere version change", async () => {
    const allowed = { permissions: { can_manage_expenses: true }, expenses: rows(0, 3) };
    const dashboard = buildExpenseDashboardResponse(allowed);
    const later = () => rerender({ dashboard, readAt: nextReadOrder() });
    const [first, ...others] = rows(0, 3);
    const changed = { ...allowed, expenses: [{ ...first, updated_at: "2027-01-01T00:00:00Z" }, ...others] };
    api.getExpensesDashboard.mockResolvedValue(buildExpenseDashboardResponse(changed));
    const { result, rerender } = renderList({ dashboard, filter: "missing" });
    await waitFor(() => expect(onOutdated).toHaveBeenCalledTimes(1));
    expect(result.current.updating).toBe(true);
    expect(result.current.noActions).toBe(false);
    later();

    api.getExpensesDashboard.mockRejectedValueOnce(new Error("offline"));
    rerender({ dashboard, filter: "attention" });
    await waitFor(() => expect(result.current.noActions).toBe(true));
    // The version change that another filter then shows does not hide the failure.
    rerender({ dashboard, filter: "missing" });
    await waitFor(() => expect(result.current.error).toBe("Could not confirm the latest expenses."));
    expect(result.current.noActions).toBe(true);
    later();
    expect(result.current.noActions).toBe(false);

    api.getExpensesDashboard.mockResolvedValue(buildExpenseDashboardResponse({
      ...allowed, permissions: { can_manage_expenses: false },
    }));
    rerender({ dashboard, filter: "missing" });
    await waitFor(() => expect(result.current.noActions).toBe(true));
    later();
    expect(result.current.noActions).toBe(false);
  });

  it("does not let a dashboard read that started before the disagreement settle it", async () => {
    const allowed = { permissions: { can_manage_expenses: true }, expenses: rows(0, 3) };
    const dashboard = buildExpenseDashboardResponse(allowed);
    const page = Promise.withResolvers<ExpenseDashboardResponse>();
    api.getExpensesDashboard.mockReturnValue(page.promise);
    const { result, rerender } = renderList({ dashboard, filter: "missing" });
    const early = nextReadOrder();
    await act(async () => page.resolve(
      buildExpenseDashboardResponse({ ...allowed, permissions: { can_manage_expenses: false } }),
    ));
    rerender({ dashboard, readAt: early });
    expect(result.current.updating).toBe(true);
    expect(result.current.error).toBe("Could not confirm the latest expenses.");
    rerender({ dashboard, readAt: nextReadOrder() });
    expect(result.current.updating).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("keeps a disagreement when another filter agrees with the same dashboard", async () => {
    const allowed = { permissions: { can_manage_expenses: true }, expenses: rows(0, 3) };
    const lost = buildExpenseDashboardResponse({ ...allowed, permissions: { can_manage_expenses: false } });
    const agrees = buildExpenseDashboardResponse(allowed);
    api.getExpensesDashboard.mockImplementation(async (_, params) => params.filter === "missing" ? lost : agrees);
    const { result, rerender } = renderList({ dashboard: buildExpenseDashboardResponse(allowed), filter: "missing" });
    await waitFor(() => expect(onOutdated).toHaveBeenCalledTimes(1));
    const dashboard = buildExpenseDashboardResponse(allowed);
    rerender({ dashboard, filter: "missing" });
    await waitFor(() => expect(result.current.error).toBe("Could not confirm the latest expenses."));

    rerender({ dashboard, filter: "attention" });
    await waitFor(() => expect(api.getExpensesDashboard.mock.lastCall?.[1].filter).toBe("attention"));
    await act(async () => {});
    expect(result.current.updating).toBe(true);
    expect(result.current.error).toBe("Could not confirm the latest expenses.");

    act(() => result.current.retry());
    expect(onOutdated).toHaveBeenCalledTimes(2);
    rerender({ dashboard: buildExpenseDashboardResponse(allowed), filter: "attention" });
    await waitFor(() => expect(result.current.updating).toBe(false));
    expect(result.current.error).toBeNull();
  });

  it("allows another automatic reread once show more agrees with a newer dashboard", async () => {
    const allowed = { permissions: { can_manage_expenses: true } };
    const dashboard = () => buildExpenseDashboardResponse({ ...allowed, expenses: rows(0, 50), next_cursor: "c50" });
    const page = (from: number, change = {}) =>
      buildExpenseDashboardResponse({ ...allowed, expenses: rows(from, 1), next_cursor: `c${from + 1}`, ...change });
    const lost = { permissions: { can_manage_expenses: false } };
    api.getExpensesDashboard
      .mockResolvedValueOnce(page(50, lost)).mockResolvedValueOnce(page(50)).mockResolvedValueOnce(page(51, lost));
    const { result, rerender } = renderList({ dashboard: dashboard() });
    const more = async () => {
      act(() => result.current.loadMore());
      await waitFor(() => expect(result.current.loadingMore).toBe(false));
    };
    await more();
    expect(onOutdated).toHaveBeenCalledTimes(1);
    rerender({ dashboard: dashboard() });
    await more();
    expect(result.current.rows).toHaveLength(51);
    await more();
    expect(onOutdated).toHaveBeenCalledTimes(2);
  });

  it("asks for one reread per disagreement, and only answers that agree allow another", async () => {
    const allowed = { permissions: { can_manage_expenses: true } };
    const dashboard = () => buildExpenseDashboardResponse({ ...allowed, expenses: rows(0, 3) });
    const page = (change = {}) => buildExpenseDashboardResponse({ ...allowed, expenses: rows(0, 3), ...change });
    const lost = { permissions: { can_manage_expenses: false }, next_cursor: "more" };
    api.getExpensesDashboard.mockImplementation(async () => page(lost));
    const { result, rerender } = renderList({ dashboard: dashboard(), filter: "missing" });
    await waitFor(() => expect(onOutdated).toHaveBeenCalledTimes(1));
    // The first page is enough. No further page is read for a list that is thrown away.
    expect(api.getExpensesDashboard).toHaveBeenCalledTimes(1);

    rerender({ dashboard: dashboard(), filter: "missing" });
    await waitFor(() => expect(result.current.error).toBe("Could not confirm the latest expenses."));
    rerender({ dashboard: dashboard(), filter: "attention" });
    await waitFor(() => expect(api.getExpensesDashboard).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.error).toBe("Could not confirm the latest expenses."));
    expect(result.current.updating).toBe(true);
    expect(onOutdated).toHaveBeenCalledTimes(1);

    act(() => result.current.retry());
    expect(onOutdated).toHaveBeenCalledTimes(2);
    api.getExpensesDashboard.mockImplementation(async () => page());
    rerender({ dashboard: dashboard(), filter: "attention" });
    await waitFor(() => expect(result.current.updating).toBe(false));
    expect(result.current.error).toBeNull();

    api.getExpensesDashboard.mockImplementation(async () => page(lost));
    rerender({ dashboard: dashboard(), filter: "attention" });
    await waitFor(() => expect(onOutdated).toHaveBeenCalledTimes(3));
  });

  it("keeps the opened rows when the dashboard refreshes, in pages of at most 100", async () => {
    const first = buildExpenseDashboardResponse({ expenses: rows(0, 50), expense_count: 200, next_cursor: "c50" });
    api.getExpensesDashboard
      .mockResolvedValueOnce(buildExpenseDashboardResponse({ expenses: rows(50, 50), next_cursor: "c100" }))
      .mockResolvedValueOnce(buildExpenseDashboardResponse({ expenses: rows(100, 50), next_cursor: "c150" }));
    const { result, rerender } = renderList({ dashboard: first });

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rows).toHaveLength(100));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rows).toHaveLength(150));
    expect(api.getExpensesDashboard).toHaveBeenLastCalledWith("trip-1", expect.objectContaining({ cursor: "c100" }));

    // Another member's write: the newest page changes and the open window reloads.
    const added = buildExpenseListItem({ id: "expense-new", title: "New bill" });
    const refreshed = buildExpenseDashboardResponse({
      expenses: [added, ...rows(0, 49)], expense_count: 201, next_cursor: "n49",
    });
    api.getExpensesDashboard.mockReset();
    api.getExpensesDashboard
      .mockResolvedValueOnce(buildExpenseDashboardResponse({ expenses: [added, ...rows(0, 99)], next_cursor: "n99" }))
      .mockResolvedValueOnce(buildExpenseDashboardResponse({ expenses: rows(99, 50), next_cursor: "n149" }));
    rerender({ dashboard: refreshed });

    expect(result.current.rows).toHaveLength(150);
    await waitFor(() => expect(result.current.rows[0]).toBe(added));
    expect(result.current.rows).toHaveLength(150);
    expect(result.current.hasMore).toBe(true);
    expect(api.getExpensesDashboard.mock.calls.map(([, options]) => [options.cursor, options.limit])).toEqual([
      [null, 100],
      ["n99", 50],
    ]);
  });

  it("holds show more until rows for the latest dashboard arrive", async () => {
    const first = buildExpenseDashboardResponse({ expenses: rows(0, 50), expense_count: 120, next_cursor: "c50" });
    api.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({ expenses: rows(50, 50), next_cursor: "c100" }),
    );
    const { result, rerender } = renderList({ dashboard: first });
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rows).toHaveLength(100));

    const reload = Promise.withResolvers<ExpenseDashboardResponse>();
    api.getExpensesDashboard.mockReset();
    api.getExpensesDashboard.mockReturnValueOnce(reload.promise);
    rerender({ dashboard: buildExpenseDashboardResponse({ expenses: rows(0, 50), expense_count: 121, next_cursor: "n" }) });

    expect(result.current.updating).toBe(true);
    expect(result.current.hasMore).toBe(false);
    act(() => result.current.loadMore());
    expect(api.getExpensesDashboard).toHaveBeenCalledTimes(1);

    await act(async () => reload.resolve(buildExpenseDashboardResponse({ expenses: rows(0, 100), next_cursor: "n100" })));
    expect(result.current.rows).toHaveLength(100);
    expect(result.current.hasMore).toBe(true);
  });

  it("waits for a pause in typing before searching on the server", async () => {
    vi.useFakeTimers();
    const dashboard = buildExpenseDashboardResponse({ expenses: rows(0, 50), expense_count: 80, next_cursor: "c" });
    api.getExpensesDashboard.mockResolvedValue(buildExpenseDashboardResponse({ expenses: rows(70, 1) }));
    const { result, rerender } = renderList({ dashboard });

    rerender({ dashboard, query: "Bil" });
    rerender({ dashboard, query: "Bill 70" });
    expect(result.current.updating).toBe(true);
    expect(api.getExpensesDashboard).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(api.getExpensesDashboard).toHaveBeenCalledExactlyOnceWith("trip-1", expect.objectContaining({
      q: "Bill 70", filter: "all", cursor: null, limit: 50,
    }));
    expect(result.current.rows.map(({ id }) => id)).toEqual(["expense-70"]);
    expect(result.current.updating).toBe(false);
  });

  it("holds reads while the dashboard is a preview", () => {
    const dashboard = buildExpenseDashboardResponse({ expenses: rows(0, 2) });
    const { result } = renderList({ dashboard, filter: "missing", paused: true });

    expect(result.current.rows).toBe(dashboard.expenses);
    expect(api.getExpensesDashboard).not.toHaveBeenCalled();
  });

  it("reports a failed filter read and retries it", async () => {
    const dashboard = buildExpenseDashboardResponse({ expenses: rows(0, 2) });
    const failure = new Error("offline");
    api.getExpensesDashboard
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(buildExpenseDashboardResponse({ expenses: rows(9, 1) }));
    const { result, rerender } = renderList({ dashboard, filter: "missing" });

    await waitFor(() => expect(result.current.error).toBe("Could not load these expenses."));
    expect(api.checkAccess).toHaveBeenCalledWith(failure);
    // The dashboard and the details are as old as the failed page, so all of them are read again.
    act(() => result.current.retry());
    expect(onOutdated).toHaveBeenCalledOnce();
    rerender({ dashboard: { ...dashboard }, filter: "missing" });
    await waitFor(() => expect(result.current.rows.map(({ id }) => id)).toEqual(["expense-9"]));
    expect(result.current.error).toBeNull();
  });
});
