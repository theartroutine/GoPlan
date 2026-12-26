import { act, fireEvent, render as renderUI, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as expenseOverview from "@/features/trips/domain/expense-overview";
import {
  buildExpenseDashboardResponse,
  buildExpenseDetailResponse,
  buildExpenseListItem,
  buildExpenseParticipantContribution,
  buildSettlementTransfer,
  buildTripSettlement,
  mockWideScreen,
} from "@/features/trips/presentation/expenses-test-helpers";
import type { TripStatus } from "@/features/trips/domain/types";

const expensesApiMock = vi.hoisted(() => ({
  confirmSettlementTransferReceived: vi.fn(),
  createExpense: vi.fn(),
  deleteExpense: vi.fn(),
  finalizeSettlement: vi.fn(),
  getExpenseDetail: vi.fn(),
  getExpensesDashboard: vi.fn(),
  markSettlementTransferSent: vi.fn(),
  reopenSettlement: vi.fn(),
  setExpenseContribution: vi.fn(),
  updateExpense: vi.fn(),
}));

const navigationMock = vi.hoisted(() => ({
  currentSearchParams: "",
  pathname: "/trips/trip-1/expenses",
  syncReplaceSearchParams: true,
  replace: vi.fn((href: string) => {
    const query = href.split("?")[1] ?? "";
    if (navigationMock.syncReplaceSearchParams) {
      navigationMock.currentSearchParams = query;
    }
  }),
}));

const tripContextMock = vi.hoisted(() => ({
  status: "PLANNING" as TripStatus,
}));

function mockExpenseSearchParams(value: string) {
  navigationMock.currentSearchParams = value;
}

function createDeferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((innerResolve) => {
    resolve = innerResolve;
  });

  return { promise, resolve };
}

vi.mock("@/features/trips/infrastructure/expense-proposals-api", () => ({
  listProposals: async () => [],
}));

vi.mock("@/features/trips/infrastructure/expenses-api", () => expensesApiMock);

vi.mock("next/navigation", () => ({
  usePathname: () => navigationMock.pathname,
  useRouter: () => ({ replace: navigationMock.replace }),
  useSearchParams: () => new URLSearchParams(navigationMock.currentSearchParams),
}));

vi.mock("@/features/trips/presentation/trip-context", () => ({
  useTripContext: () => ({
    tripId: "trip-1",
    data: {
      trip: {
        status: tripContextMock.status,
      },
      members: [
        {
          membership_id: "membership-captain",
          user: { id: "user-collector", display_name: "Minh Nguyen", identify_tag: "@minh" },
          role: "CAPTAIN",
          joined_at: "2026-05-01T00:00:00Z",
        },
        {
          membership_id: "membership-member",
          user: { id: "user-member", display_name: "Linh Tran", identify_tag: "@linh" },
          role: "MEMBER",
          joined_at: "2026-05-01T00:00:00Z",
        },
      ],
    },
    refresh: vi.fn(),
  }),
}));

vi.mock("@/features/auth/application/auth-context", () => ({
  useAuth: () => ({
    user: { id: "user-payer" },
    status: "authenticated",
  }),
}));

import { ExpensesTab } from "@/features/trips/presentation/expenses-tab";
import { TripDraftsProvider } from "@/features/trips/presentation/trip-drafts";
import { TripTabDataProvider } from "@/features/trips/presentation/trip-tab-data";

function render(ui: React.ReactElement) {
  return renderUI(ui, { wrapper: TripTabDataProvider });
}

// List controls only appear for longer lists, so filter tests pad the list.
const FILLER_EXPENSES = ["x", "y", "z"].map((id) => buildExpenseListItem({
  id: `expense-filler-${id}`,
  title: `Filler ${id}`,
  status: "FUNDED",
  missing_amount: "0",
  surplus_amount: "0",
}));

describe("ExpensesTab", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    for (const mock of Object.values(expensesApiMock)) {
      mock.mockReset();
    }
    navigationMock.currentSearchParams = "";
    navigationMock.syncReplaceSearchParams = true;
    navigationMock.replace.mockClear();
    tripContextMock.status = "PLANNING";
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: undefined,
    });
    expensesApiMock.getExpenseDetail.mockResolvedValue(buildExpenseDetailResponse());
  });

  it("shows loading state then renders summary metrics and expense rows", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        expenses: [
          buildExpenseListItem({
            id: "expense-hotel",
            title: "Hotel deposit",
            total_amount: "2000000.00",
            paid_amount: "2000000.00",
            missing_amount: "0.00",
            status: "FUNDED",
          }),
        ],
      }),
    );

    render(<ExpensesTab />);

    expect(screen.getByTestId("expenses-loading")).not.toBeNull();

    expect(await screen.findByText("Spent")).not.toBeNull();
    expect(screen.getByText(/400\.000\s*₫ still to collect/)).not.toBeNull();
    const row = screen.getByRole("button", { name: /Hotel deposit/i });
    expect(row.textContent).not.toMatch(/Missing|Surplus/);
  });

  it("shows the authenticated collector paying out surplus despite contributing above their share", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        summary: {
          total_amount: "200000",
          paid_amount: "250000",
          missing_amount: "0",
          surplus_amount: "50000",
        },
        my_balance: { balance: "20000", surplus_held: "50000" },
        member_balances: {
          "user-member": { balance: "30000" },
          "user-payer": { balance: "-30000" },
        },
      }),
    );

    render(<ExpensesTab />);

    const summary = await screen.findByRole("region", { name: "You'd pay" });
    expect(within(summary).getByText("30.000 ₫")).toBeInTheDocument();
    expect(screen.getByText("50.000 ₫ collected extra")).toBeInTheDocument();
    expect(within(summary).getByText("You paid minus your share")).toBeInTheDocument();
    expect(within(summary).getByText("+20.000 ₫")).toBeInTheDocument();
    expect(within(summary).getByText("Group money you hold")).toBeInTheDocument();
    expect(within(summary).getByText("50.000 ₫")).toBeInTheDocument();
    expect(within(summary).queryByText(/owed|receive/i)).toBeNull();
  });

  it("renders financial status values for underfunded, funded, and overfunded expenses", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        expenses: [
          buildExpenseListItem({
            id: "expense-underfunded",
            title: "Dinner in Da Nang",
            missing_amount: "400000.00",
            surplus_amount: "0.00",
            status: "UNDERFUNDED",
          }),
          buildExpenseListItem({
            id: "expense-funded",
            title: "Hotel deposit",
            total_amount: "2000000.00",
            paid_amount: "2000000.00",
            missing_amount: "0.00",
            surplus_amount: "0.00",
            status: "FUNDED",
          }),
          buildExpenseListItem({
            id: "expense-overfunded",
            title: "Boat tickets",
            paid_amount: "1250000.00",
            missing_amount: "0.00",
            surplus_amount: "50000.00",
            status: "OVERFUNDED",
            collector: { id: "user-linh", display_name: "Linh Tran", identify_tag: "@linh" },
          }),
        ],
      }),
    );

    render(<ExpensesTab />);

    expect(await screen.findByRole("button", { name: /Dinner in Da Nang/i })).not.toBeNull();
    expect(screen.getByRole("button", { name: /Hotel deposit/i })).not.toBeNull();
    expect(screen.getByRole("button", { name: /Boat tickets/i })).not.toBeNull();
    expect(screen.getByRole("button", { name: /Dinner in Da Nang/i }).textContent).toMatch(/Missing 400\.000\s*₫/);
    expect(screen.getByRole("button", { name: /Hotel deposit/i }).textContent).toMatch(/2\.000\.000\s*₫/);
    const overfundedRow = screen.getByRole("button", { name: /Boat tickets/i });
    expect(overfundedRow.textContent).toMatch(/Surplus 50\.000\s*₫/);
    expect(overfundedRow.textContent).toContain("Linh Tran");
  });

  it("renders compact expense rows with filters and search", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        expenses: [
          buildExpenseListItem({
            id: "expense-funded",
            title: "Book Xe",
            description: "Phuong Trang",
            status: "FUNDED",
            missing_amount: "0",
            surplus_amount: "0",
            total_amount: "1500000",
            paid_amount: "1500000",
          }),
          buildExpenseListItem({
            id: "expense-missing",
            title: "Hotel deposit",
            status: "UNDERFUNDED",
            missing_amount: "2200000",
            surplus_amount: "0",
            collector: { id: "user-linh", display_name: "Linh Tran", identify_tag: "@linh" },
          }),
          buildExpenseListItem({
            id: "expense-over",
            title: "Tiền bia",
            status: "OVERFUNDED",
            missing_amount: "0",
            surplus_amount: "100000",
          }),
          ...FILLER_EXPENSES,
        ],
      }),
    );

    render(<ExpensesTab />);

    expect(await screen.findByRole("button", { name: /Open Book Xe/i })).not.toBeNull();
    expect(screen.getByRole("button", { name: "All 6" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Need attention 2" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Missing 1" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Surplus 1" })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Need attention 2" }));

    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenCalledWith(
        "/trips/trip-1/expenses?expense=expense-missing&filter=attention",
        { scroll: false },
      );
    });

    fireEvent.change(screen.getByLabelText("Search expenses"), {
      target: { value: "bia" },
    });

    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenLastCalledWith(
        "/trips/trip-1/expenses?expense=expense-over&filter=attention&q=bia",
        { scroll: false },
      );
    });
  });

  it("skips unchanged rows while typing but selects with the latest pending filter and search", async () => {
    const rowProblem = vi.spyOn(expenseOverview, "getExpenseRowProblem");
    mockExpenseSearchParams("expense=expense-food&from=overview");
    navigationMock.syncReplaceSearchParams = false;
    const second = buildExpenseListItem({ id: "expense-boat", title: "Dinner cruise" });
    expensesApiMock.getExpensesDashboard.mockResolvedValue(buildExpenseDashboardResponse({
      expenses: [
        buildExpenseListItem(),
        second,
        buildExpenseListItem({ id: "expense-taxi", title: "Taxi", description: "" }),
        ...FILLER_EXPENSES,
      ],
    }));
    expensesApiMock.getExpenseDetail.mockResolvedValueOnce(buildExpenseDetailResponse())
      .mockResolvedValueOnce(buildExpenseDetailResponse(second));

    render(<ExpensesTab />);
    const row = await screen.findByRole("button", { name: "Open Dinner cruise" });
    expect(rowProblem).toHaveBeenCalledWith(second);
    rowProblem.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Missing 3" }));
    fireEvent.change(screen.getByLabelText("Search expenses"), { target: { value: "Dinner" } });
    expect(screen.getByRole("region", { name: "Expense list" }).getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("button", { name: "Open Taxi" })).toBeNull();
    expect(rowProblem).not.toHaveBeenCalled();

    fireEvent.click(row);
    expect(navigationMock.replace).toHaveBeenLastCalledWith(
      "/trips/trip-1/expenses?expense=expense-boat&from=overview&filter=missing&q=Dinner",
      { scroll: false },
    );
    expect(row.getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByRole("dialog", { name: "Details for Dinner cruise" })).not.toBeNull();
  });

  it("shows trip-wide counts and loads older expenses with the next cursor", async () => {
    const newest = buildExpenseListItem({ id: "expense-new", title: "Newest dinner" });
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(buildExpenseDashboardResponse({
      expenses: [newest, ...FILLER_EXPENSES],
      expense_count: 5,
      expense_counts: { all: 5, attention: 0, missing: 0, overfunded: 0 },
      next_cursor: "cursor-2",
    }));
    const older = createDeferred<ReturnType<typeof buildExpenseDashboardResponse>>();
    expensesApiMock.getExpensesDashboard.mockReturnValueOnce(older.promise);

    render(<ExpensesTab />);

    expect(await screen.findByText("Newest dinner")).toBeVisible();
    expect(screen.getByText("5 expenses")).toBeVisible();
    expect(screen.getByText("Showing 4 of 5")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show more expenses" }));

    expect(expensesApiMock.getExpensesDashboard).toHaveBeenLastCalledWith(
      "trip-1", expect.objectContaining({ cursor: "cursor-2", filter: "all", q: "" }),
    );
    expect(screen.getByRole("button", { name: "Show more expenses" })).toBeDisabled();
    act(() => older.resolve(buildExpenseDashboardResponse({
      expenses: [buildExpenseListItem({ id: "expense-old", title: "First taxi" })],
      expense_count: 5,
    })));

    expect(await screen.findByText("First taxi")).toBeVisible();
    expect(screen.getByText("Newest dinner")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Show more expenses" })).toBeNull();
  });

  it("filters on the server so older matching expenses appear", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(buildExpenseDashboardResponse({
      expenses: FILLER_EXPENSES.concat(buildExpenseListItem({ id: "expense-paid", title: "Paid lunch", status: "FUNDED" })),
      expense_count: 120,
      expense_counts: { all: 120, attention: 40, missing: 30, overfunded: 10 },
      next_cursor: "cursor-2",
    }));
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(buildExpenseDashboardResponse({
      expenses: [buildExpenseListItem({ id: "expense-old-missing", title: "Old deposit", status: "UNDERFUNDED" })],
      expense_count: 120,
    }));

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: "Missing 30" }));

    expect(await screen.findByText("Old deposit")).toBeVisible();
    expect(expensesApiMock.getExpensesDashboard).toHaveBeenLastCalledWith(
      "trip-1", expect.objectContaining({ filter: "missing", q: "", cursor: null }),
    );
    expect(screen.queryByText("Paid lunch")).toBeNull();
    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenLastCalledWith(
        "/trips/trip-1/expenses?filter=missing&expense=expense-old-missing",
        { scroll: false },
      );
    });
  });

  it("uses URL query state for selected expense and canonicalizes invalid query values", async () => {
    mockExpenseSearchParams("expense=expense-over&filter=attention&q=bia");
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        expenses: [
          buildExpenseListItem({ id: "expense-funded", title: "Book Xe", status: "FUNDED", missing_amount: "0", surplus_amount: "0" }),
          buildExpenseListItem({ id: "expense-over", title: "Tiền bia", status: "OVERFUNDED", missing_amount: "0", surplus_amount: "100000" }),
        ],
      }),
    );
    expensesApiMock.getExpenseDetail.mockResolvedValueOnce(
      buildExpenseDetailResponse({ id: "expense-over", title: "Tiền bia" }),
    );

    render(<ExpensesTab />);

    await waitFor(() => {
      expect(expensesApiMock.getExpenseDetail).toHaveBeenCalledWith("trip-1", "expense-over", expect.anything());
    });
    expect(screen.queryByRole("dialog", { name: "Details for Tiền bia" })).toBeNull();
    expect(screen.getByRole("button", { name: /Open Tiền bia/i }).getAttribute("aria-pressed")).toBe("true");
    expect(navigationMock.replace).not.toHaveBeenCalledWith(expect.stringContaining("expense-funded"), expect.anything());
  });

  it("selects the nearest visible expense after deleting the current one", async () => {
    expensesApiMock.getExpensesDashboard
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({
          permissions: { can_manage_expenses: true },
          expenses: [
            buildExpenseListItem({ id: "expense-a", title: "Expense A" }),
            buildExpenseListItem({ id: "expense-b", title: "Expense B" }),
            buildExpenseListItem({ id: "expense-c", title: "Expense C" }),
          ],
        }),
      )
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({
          permissions: { can_manage_expenses: true },
          expenses: [
            buildExpenseListItem({ id: "expense-a", title: "Expense A" }),
            buildExpenseListItem({ id: "expense-c", title: "Expense C" }),
          ],
        }),
      );
    expensesApiMock.getExpenseDetail.mockResolvedValue(
      buildExpenseDetailResponse({ id: "expense-b", title: "Expense B" }),
    );
    expensesApiMock.deleteExpense.mockResolvedValueOnce(undefined);

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Open Expense B/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete expense" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenLastCalledWith(
        "/trips/trip-1/expenses?expense=expense-c",
        { scroll: false },
      );
    });
  });

  it("keeps the latest optimistic query state when an older router commit arrives late", async () => {
    navigationMock.syncReplaceSearchParams = false;
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        expenses: [
          buildExpenseListItem({
            id: "expense-funded",
            title: "Book Xe",
            description: "Phuong Trang",
            status: "FUNDED",
            missing_amount: "0",
            surplus_amount: "0",
          }),
          buildExpenseListItem({
            id: "expense-missing",
            title: "Hotel deposit",
            status: "UNDERFUNDED",
            missing_amount: "2200000",
            surplus_amount: "0",
          }),
          buildExpenseListItem({
            id: "expense-over",
            title: "Tiền bia",
            status: "OVERFUNDED",
            missing_amount: "0",
            surplus_amount: "100000",
          }),
          ...FILLER_EXPENSES,
        ],
      }),
    );

    const { rerender } = render(<ExpensesTab />);

    expect(await screen.findByRole("button", { name: /Open Book Xe/i })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Need attention 2" }));

    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenLastCalledWith(
        "/trips/trip-1/expenses?expense=expense-missing&filter=attention",
        { scroll: false },
      );
    });

    fireEvent.change(screen.getByLabelText("Search expenses"), {
      target: { value: "bia" },
    });

    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenLastCalledWith(
        "/trips/trip-1/expenses?expense=expense-over&filter=attention&q=bia",
        { scroll: false },
      );
    });

    mockExpenseSearchParams("expense=expense-missing&filter=attention");
    rerender(<ExpensesTab />);

    await waitFor(() => {
      expect((screen.getByLabelText("Search expenses") as HTMLInputElement).value).toBe("bia");
    });
    expect(screen.getByRole("button", { name: /Open Tiền bia/i }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: /Open Hotel deposit/i })).toBeNull();
  });

  it("renders an empty state when the dashboard has no expenses", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        expenses: [],
      }),
    );

    render(<ExpensesTab />);

    expect(await screen.findByText("No expenses yet")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Add expense" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Finalize settlement" })).toBeNull();
    expect(screen.queryByRole("heading", { name: /Needs you/ })).toBeNull();
    expect(screen.queryByText("How this is calculated")).toBeNull();
  });

  it("says no transfers are needed when a finalized settlement has none", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({ settlement: buildTripSettlement({ transfers: [] }) }),
    );

    render(<ExpensesTab />);

    expect(await screen.findByText(/No transfers needed\./)).not.toBeNull();
    expect(screen.queryByText(/received$/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Reopen settlement" })).toBeNull();
  });

  it("tells the captain no transfers are needed and keeps reopen available", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        settlement: buildTripSettlement({ transfers: [] }),
      }),
    );

    render(<ExpensesTab />);

    expect(await screen.findByText(/No transfers needed\./)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Reopen settlement" })).not.toBeNull();
  });

  it("renders an error state with a retry affordance", async () => {
    expensesApiMock.getExpensesDashboard
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce(buildExpenseDashboardResponse());

    render(<ExpensesTab />);

    expect(await screen.findByText("Could not load the expenses dashboard.")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByRole("button", { name: /Dinner in Da Nang/i })).not.toBeNull();
  });

  it("aborts an in-flight retry when the expenses tab unmounts", async () => {
    let resolveRetry: (value: ReturnType<typeof buildExpenseDashboardResponse>) => void = () => {};
    let retrySignal: AbortSignal | undefined;

    expensesApiMock.getExpensesDashboard
      .mockRejectedValueOnce(new Error("Network error"))
      .mockImplementationOnce((_tripId, options?: { signal?: AbortSignal }) => {
        retrySignal = options?.signal;
        return new Promise((resolve) => {
          resolveRetry = resolve;
        });
      });

    const { unmount } = render(<ExpensesTab />);

    expect(await screen.findByText("Could not load the expenses dashboard.")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(2);
    });
    expect(retrySignal).toBeInstanceOf(AbortSignal);

    unmount();

    expect(retrySignal?.aborted).toBe(true);

    await act(async () => {
      resolveRetry(buildExpenseDashboardResponse());
    });
  });

  it("opens a fixed right-side detail drawer when selecting an expense", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        expenses: [
          buildExpenseListItem({ id: "expense-food", title: "Dinner in Da Nang" }),
          buildExpenseListItem({
            id: "expense-van",
            title: "Airport van",
            description: "Two-way van transfer",
            total_amount: "900000.00",
            paid_amount: "300000.00",
            missing_amount: "600000.00",
            status: "UNDERFUNDED",
            collector: { id: "user-linh", display_name: "Linh Tran", identify_tag: "@linh" },
          }),
        ],
      }),
    );

    render(<ExpensesTab />);

    expect(await screen.findByRole("button", { name: /Dinner in Da Nang/i })).not.toBeNull();
    expect(screen.queryByRole("dialog", { name: "Details for Airport van" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Airport van/i }));

    const drawer = await screen.findByRole("dialog", { name: "Details for Airport van" });
    expect(drawer.className).toContain("right-0");
    expect(drawer.className).toContain("fixed");
    expect(screen.getAllByText("Two-way van transfer").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Linh Tran").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Close expense details" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Details for Airport van" })).toBeNull();
    });
  });

  it("renders selected expense detail as a workbench with contextual contribution guidance", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        expenses: [
          buildExpenseListItem({
            id: "expense-food",
            title: "Dinner in Da Nang",
            status: "UNDERFUNDED",
            missing_amount: "400000",
          }),
        ],
      }),
    );
    expensesApiMock.getExpenseDetail.mockResolvedValueOnce(
      buildExpenseDetailResponse({
        id: "expense-food",
        status: "UNDERFUNDED",
        missing_amount: "400000",
        participants: [
          buildExpenseDetailResponse().participants[0],
          {
            user_id: "user-member",
            display_name: "Linh Tran",
            identify_tag: "@linh",
            share_amount: "600000",
            contributed_amount: "0",
            balance: "-600000",
          },
        ],
      }),
    );

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));

    await waitFor(() => {
      expect(screen.getAllByRole("heading", { name: "Details for Dinner in Da Nang" }).length).toBeGreaterThan(0);
    });
    expect(screen.getByRole("complementary", { name: "Expense details" })).toHaveTextContent(/Linh Tran.*-600\.000/);
    expect(screen.getByRole("button", { name: "Edit expense" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Delete expense" })).not.toBeNull();
  });

  it("opens create dialog, submits an expense, and reloads the dashboard", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
    ).mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        expenses: [buildExpenseListItem({ id: "expense-created", title: "Hotel deposit" }), buildExpenseListItem()],
      }),
    );
    expensesApiMock.createExpense.mockResolvedValueOnce({
      id: "expense-created",
      title: "Hotel deposit",
      description: "First night",
      total_amount: "1500000",
      currency_code: "VND",
      locked_at: null,
      created_at: "2026-05-01T00:00:00Z",
    });

    render(<ExpensesTab />);

    const createButtons = await screen.findAllByRole("button", { name: "Add expense" });
    fireEvent.click(createButtons[0]);
    fireEvent.change(screen.getByLabelText("Expense name"), {
      target: { value: "Hotel deposit" },
    });
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "First night" },
    });
    fireEvent.change(screen.getByLabelText("Total amount"), {
      target: { value: "1.500.000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create expense" }));

    await waitFor(() => {
      expect(expensesApiMock.createExpense).toHaveBeenCalledWith("trip-1", {
        collector_id: "user-collector",
        participant_ids: ["user-collector", "user-member"],
        check_participant_order: true,
        currency_code: "VND",
        title: "Hotel deposit",
        description: "First night",
        total_amount: "1500000",
        request_id: expect.any(String),
      });
    });
    await waitFor(() => {
      expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(2);
    });
    // The refreshed rows must not be judged by the previous page: the new expense stays selected.
    await screen.findByRole("button", { name: /Open Hotel deposit/ });
    expect(navigationMock.currentSearchParams).toBe("expense=expense-created");
  });

  it("keeps an expense beyond the first page selected after a reload until Django says it is gone", async () => {
    mockExpenseSearchParams("expense=0b6e6a51-8c3e-4f61-9d0e-6f7a1c2b3d41");
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(buildExpenseDashboardResponse({
      expenses: [buildExpenseListItem({ id: "expense-newest", title: "Newest" })],
      expense_count: 51,
      next_cursor: "c2",
    }));
    expensesApiMock.getExpenseDetail.mockResolvedValueOnce(
      buildExpenseDetailResponse({ id: "0b6e6a51-8c3e-4f61-9d0e-6f7a1c2b3d41", title: "Older hotel" }),
    );

    render(<ExpensesTab />);

    await screen.findByRole("button", { name: /Open Newest/ });
    await waitFor(() => {
      expect(expensesApiMock.getExpenseDetail).toHaveBeenCalledWith("trip-1", "0b6e6a51-8c3e-4f61-9d0e-6f7a1c2b3d41", expect.anything());
    });
    expect(navigationMock.replace).not.toHaveBeenCalled();
    expect(navigationMock.currentSearchParams).toBe("expense=0b6e6a51-8c3e-4f61-9d0e-6f7a1c2b3d41");
  });

  it("selects another expense when the requested one beyond the first page was deleted", async () => {
    mockExpenseSearchParams("expense=7d1f2e30-5a4b-4c6d-8e9f-0a1b2c3d4e5f");
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(buildExpenseDashboardResponse({
      expenses: [buildExpenseListItem({ id: "expense-newest", title: "Newest" })],
      expense_count: 51,
      next_cursor: "c2",
    }));
    expensesApiMock.getExpenseDetail.mockReset();
    expensesApiMock.getExpenseDetail
      .mockRejectedValueOnce({ response: { status: 404, data: { error_code: "EXPENSE_NOT_FOUND" } } })
      .mockResolvedValue(buildExpenseDetailResponse({ id: "expense-newest" }));

    render(<ExpensesTab />);

    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenLastCalledWith(
        "/trips/trip-1/expenses?expense=expense-newest", { scroll: false },
      );
    });
  });

  it("leaves a kept selection once its detail no longer matches the filter", async () => {
    mockExpenseSearchParams("filter=missing&expense=3c2b1a09-8d7e-4f6a-9b5c-4d3e2f1a0b9c");
    const missing = buildExpenseListItem({ id: "expense-missing", title: "Still missing", status: "UNDERFUNDED" });
    expensesApiMock.getExpensesDashboard.mockResolvedValue(buildExpenseDashboardResponse({
      expenses: [missing],
      expense_count: 120,
      expense_counts: { all: 120, attention: 60, missing: 60, overfunded: 0 },
      next_cursor: "c2",
    }));
    expensesApiMock.getExpenseDetail.mockReset();
    expensesApiMock.getExpenseDetail
      .mockResolvedValueOnce(buildExpenseDetailResponse({
        id: "3c2b1a09-8d7e-4f6a-9b5c-4d3e2f1a0b9c", status: "FUNDED", missing_amount: "0", surplus_amount: "0",
      }))
      .mockResolvedValue(buildExpenseDetailResponse({ id: "expense-missing", status: "UNDERFUNDED" }));

    render(<ExpensesTab />);

    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenLastCalledWith(
        "/trips/trip-1/expenses?filter=missing&expense=expense-missing", { scroll: false },
      );
    });
  });

  it("lets captain finalize an unlocked funded settlement after confirmation", async () => {
    expensesApiMock.getExpensesDashboard
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({
          permissions: { can_manage_expenses: true },
          summary: {
            total_amount: "1200000",
            paid_amount: "1200000",
            missing_amount: "0",
            surplus_amount: "0",
          },
          expenses: [
            buildExpenseListItem({
              paid_amount: "1200000",
              missing_amount: "0",
              status: "FUNDED",
            }),
          ],
        }),
      )
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({
          permissions: { can_manage_expenses: true },
          settlement: buildTripSettlement(),
        }),
      );
    expensesApiMock.finalizeSettlement.mockResolvedValueOnce(buildTripSettlement());

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: "Finalize settlement" }));
    fireEvent.click(screen.getByRole("button", { name: "Finalize" }));

    await waitFor(() => {
      expect(expensesApiMock.finalizeSettlement).toHaveBeenCalledWith("trip-1", expect.any(String));
    });
    await waitFor(() => {
      expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(2);
    });
  });

  it("explains why the captain cannot finalize while money is missing", async () => {
    // A leftover search must not hide the unpaid expenses this step points to.
    mockExpenseSearchParams("q=taxi");
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        summary: { total_amount: "1200000", paid_amount: "200000", missing_amount: "1000000", surplus_amount: "0" },
      }),
    );

    render(<ExpensesTab />);

    expect(await screen.findByText(/1\.000\.000\s*₫ still to collect/)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Finalize settlement" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show unpaid" }));
    await waitFor(() => {
      expect(navigationMock.replace).toHaveBeenLastCalledWith(
        "/trips/trip-1/expenses?expense=expense-food&filter=missing",
        { scroll: false },
      );
    });
  });

  it("lets captain reopen a finalized settlement after confirmation", async () => {
    expensesApiMock.getExpensesDashboard
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({
          permissions: { can_manage_expenses: true },
          settlement: buildTripSettlement(),
        }),
      )
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({
          permissions: { can_manage_expenses: true },
          settlement: null,
        }),
      );
    expensesApiMock.reopenSettlement.mockResolvedValueOnce(
      buildTripSettlement({ status: "REOPENED" }),
    );

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: "Reopen settlement" }));
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));

    await waitFor(() => {
      expect(expensesApiMock.reopenSettlement).toHaveBeenCalledWith("trip-1");
    });
    await waitFor(() => {
      expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(2);
    });
  });

  it("keeps other transfers available but hides reopen after a payment", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        settlement: buildTripSettlement({
          transfers: [
            buildSettlementTransfer(),
            buildSettlementTransfer({
              id: "transfer-2",
              payer_marked_sent_at: "2026-05-01T12:30:00Z",
              recipient_confirmed_at: "2026-05-01T12:35:00Z",
            }),
          ],
        }),
      }),
    );

    render(<ExpensesTab />);

    expect(await screen.findByRole("button", { name: "I sent it" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Reopen settlement" })).toBeNull();
  });

  it("disables reopening while the dashboard refreshes after marking a transfer sent", async () => {
    const settlement = buildTripSettlement();
    const permissions = { can_manage_expenses: true };
    const refresh = createDeferred<ReturnType<typeof buildExpenseDashboardResponse>>();
    expensesApiMock.getExpensesDashboard
      .mockResolvedValueOnce(buildExpenseDashboardResponse({ permissions, settlement }))
      .mockReturnValueOnce(refresh.promise);
    const sent = buildSettlementTransfer({ payer_marked_sent_at: "2026-05-01T12:30:00Z" });
    expensesApiMock.markSettlementTransferSent.mockResolvedValueOnce(sent);

    render(<ExpensesTab />);
    fireEvent.click(await screen.findByRole("button", { name: "I sent it" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Reopen settlement" })).toBeDisabled();
    refresh.resolve(buildExpenseDashboardResponse({
      permissions,
      settlement: buildTripSettlement({ transfers: [sent] }),
    }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Reopen settlement" })).toBeNull());
  });

  it("refreshes a stale reopen dialog and lets the recipient confirm a sent payment", async () => {
    const permissions = { can_manage_expenses: true };
    const { payer, recipient } = buildSettlementTransfer();
    const transfer = buildSettlementTransfer({ payer: recipient, recipient: payer });
    const dashboard = buildExpenseDashboardResponse({
      permissions,
      settlement: buildTripSettlement({ transfers: [transfer] }),
    });
    const refresh = createDeferred<typeof dashboard>();
    expensesApiMock.getExpensesDashboard
      .mockResolvedValueOnce(dashboard)
      .mockReturnValueOnce(refresh.promise);
    expensesApiMock.reopenSettlement.mockRejectedValueOnce({
      response: { status: 409, data: { error_code: "SETTLEMENT_TRANSFER_ACTIVITY" } },
    });

    render(<ExpensesTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen settlement" }));
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));

    await waitFor(() => expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Reopen settlement" })).toBeDisabled();
    refresh.resolve({
      ...dashboard,
      settlement: buildTripSettlement({
        transfers: [{ ...transfer, payer_marked_sent_at: "2026-05-01T12:30:00Z" }],
      }),
    });

    expect(await screen.findByRole("button", { name: "I received it" })).not.toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reopen settlement" })).toBeNull();
    expect(screen.getByText("Sent")).not.toBeNull();
  });

  it("refreshes the selected expense detail after reopening settlement", async () => {
    // Wide screens keep the ledger usable while the detail is open.
    mockWideScreen();
    const selectedExpense = buildExpenseListItem({
      id: "expense-hotel",
      title: "Hotel deposit",
      locked: true,
      status: "FUNDED",
      paid_amount: "1200000",
      missing_amount: "0",
    });

    expensesApiMock.getExpensesDashboard
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({
          permissions: { can_manage_expenses: true },
          settlement: buildTripSettlement(),
          expenses: [selectedExpense],
        }),
      )
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({
          permissions: { can_manage_expenses: true },
          settlement: null,
          expenses: [{ ...selectedExpense, locked: false }],
        }),
      );
    expensesApiMock.getExpenseDetail
      .mockResolvedValueOnce(
        buildExpenseDetailResponse({
          id: "expense-hotel",
          title: "Hotel deposit",
          locked: true,
          locked_at: "2026-05-01T12:00:00Z",
        }),
      )
      .mockResolvedValueOnce(
        buildExpenseDetailResponse({
          id: "expense-hotel",
          title: "Hotel deposit",
          locked: false,
          locked_at: null,
        }),
      );
    expensesApiMock.reopenSettlement.mockResolvedValueOnce(
      buildTripSettlement({ status: "REOPENED" }),
    );

    render(<ExpensesTab />);

    await waitFor(() => {
      expect(expensesApiMock.getExpenseDetail).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(await screen.findByRole("button", { name: "Open Hotel deposit" }));

    expect(
      await screen.findByText("Expenses and contributions are locked while the settlement is finalized."),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Reopen settlement" }));
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));

    await waitFor(() => {
      expect(expensesApiMock.getExpenseDetail).toHaveBeenCalledTimes(2);
    });
    fireEvent.click(screen.getByRole("button", { name: "Open Hotel deposit" }));
    expect(await screen.findByRole("region", { name: "Details for Hotel deposit" })).not.toBeNull();
    await waitFor(() => {
      expect(
        screen.queryByText("This expense is locked and cannot be changed."),
      ).toBeNull();
    });
    expect(
      screen.queryByText("Expenses and contributions are locked while the settlement is finalized."),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Edit expense" })).not.toBeNull();
  });

  it("retries a lost create with the same request id and starts a new id for the next form", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValue(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
    );
    const created = {
      id: "expense-created",
      title: "Taxi",
      description: "",
      total_amount: "40000",
      currency_code: "VND",
      locked_at: null,
      created_at: "2026-05-01T00:00:00Z",
    };
    // The first 201 never reaches the browser, so the dialog stays open.
    expensesApiMock.createExpense
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockResolvedValueOnce(created)
      .mockResolvedValueOnce({ ...created, id: "expense-next" });

    render(<ExpensesTab />);

    fireEvent.click((await screen.findAllByRole("button", { name: "Add expense" }))[0]);
    fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Taxi" } });
    fireEvent.change(screen.getByLabelText("Total amount"), { target: { value: "40000" } });
    fireEvent.click(screen.getByRole("button", { name: "Create expense" }));
    await waitFor(() => expect(expensesApiMock.createExpense).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("button", { name: "Create expense" }));
    await waitFor(() => expect(expensesApiMock.createExpense).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Create expense" })).toBeNull());

    fireEvent.click((await screen.findAllByRole("button", { name: "Add expense" }))[0]);
    fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Taxi" } });
    fireEvent.change(screen.getByLabelText("Total amount"), { target: { value: "40000" } });
    fireEvent.click(screen.getByRole("button", { name: "Create expense" }));
    await waitFor(() => expect(expensesApiMock.createExpense).toHaveBeenCalledTimes(3));

    const ids = expensesApiMock.createExpense.mock.calls.map(([, payload]) => payload.request_id);
    expect(ids[0]).toEqual(expect.any(String));
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("normalizes comma-grouped VND create input and rejects VND decimal fractions", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValue(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
    );
    expensesApiMock.createExpense.mockResolvedValue({
      id: "expense-created",
      title: "Hotel deposit",
      description: "",
      total_amount: "1500000",
      currency_code: "VND",
      locked_at: null,
      created_at: "2026-05-01T00:00:00Z",
    });

    render(<ExpensesTab />);

    const emptyStateCreateButtons = await screen.findAllByRole("button", { name: "Add expense" });
    fireEvent.click(emptyStateCreateButtons[0]);
    fireEvent.change(screen.getByLabelText("Expense name"), {
      target: { value: "Hotel deposit" },
    });
    fireEvent.change(screen.getByLabelText("Total amount"), {
      target: { value: "1,500,000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create expense" }));

    await waitFor(() => {
      expect(expensesApiMock.createExpense).toHaveBeenCalledWith(
        "trip-1",
        expect.objectContaining({ total_amount: "1500000" }),
      );
    });

    fireEvent.click(await screen.findByRole("button", { name: "Add expense" }));
    fireEvent.change(screen.getByLabelText("Expense name"), {
      target: { value: "Invalid decimal" },
    });
    fireEvent.change(screen.getByLabelText("Total amount"), {
      target: { value: "1500000.50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create expense" }));

    expect(await screen.findByText(/^Enter a valid total amount\. Enter a whole amount in VND/)).not.toBeNull();
    expect(expensesApiMock.createExpense).toHaveBeenCalledTimes(1);
  });

  it("uses an empty dashboard trip currency when creating the first USD expense", async () => {
    const emptyUsdDashboard = {
      ...buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        expenses: [],
        summary: {
          total_amount: "0",
          paid_amount: "0",
          missing_amount: "0",
          surplus_amount: "0",
        },
        my_balance: { balance: "0" },
      }),
      currency_code: "USD",
    };
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(emptyUsdDashboard).mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        currency_code: "USD",
        permissions: { can_manage_expenses: true },
        expenses: [
          buildExpenseListItem({
            id: "expense-created",
            title: "Coffee",
            total_amount: "10.50",
            currency_code: "USD",
          }),
        ],
      }),
    );
    expensesApiMock.createExpense.mockResolvedValueOnce({
      id: "expense-created",
      title: "Coffee",
      description: "",
      total_amount: "10.50",
      currency_code: "USD",
      locked_at: null,
      created_at: "2026-05-01T00:00:00Z",
    });

    render(<ExpensesTab />);

    const emptyUsdCreateButtons = await screen.findAllByRole("button", { name: "Add expense" });
    fireEvent.click(emptyUsdCreateButtons[0]);
    expect(screen.getAllByText("USD").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Expense name"), {
      target: { value: "Coffee" },
    });
    fireEvent.change(screen.getByLabelText("Total amount"), {
      target: { value: "10.50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create expense" }));

    await waitFor(() => {
      expect(expensesApiMock.createExpense).toHaveBeenCalledWith("trip-1", {
        collector_id: "user-collector",
        participant_ids: ["user-collector", "user-member"],
        check_participant_order: true,
        currency_code: "USD",
        title: "Coffee",
        description: "",
        total_amount: "10.50",
        request_id: expect.any(String),
      });
    });
    expect(screen.queryByText(/Enter a valid total amount\./)).toBeNull();
  });

  it("hides expense management controls for member and finalized settlement", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: false } }),
    );

    const { unmount } = render(<ExpensesTab />);

    expect(await screen.findByRole("button", { name: /Dinner in Da Nang/i })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Add expense" })).toBeNull();

    unmount();
    vi.resetAllMocks();
    expensesApiMock.getExpenseDetail.mockResolvedValue(buildExpenseDetailResponse({ locked: true }));
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        settlement: buildTripSettlement(),
      }),
    );

    render(<ExpensesTab />);

    expect(await screen.findByText(/^Locked since /)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Dinner in Da Nang/i }));
    expect(screen.getByText("Expenses and contributions are locked while the settlement is finalized.")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Add expense" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit expense" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete expense" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit contribution/ })).toBeNull();
  });

  it("hides expense management controls for terminal trips", async () => {
    tripContextMock.status = "COMPLETED";
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
    );
    expensesApiMock.getExpenseDetail.mockResolvedValue(
      buildExpenseDetailResponse({ locked: false }),
    );

    render(<ExpensesTab />);

    expect(await screen.findByText("Locked")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Finalize settlement" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add expense" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Dinner in Da Nang/i }));

    expect(
      screen.getByText("This trip is completed or cancelled. Expenses can no longer be changed."),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Edit expense" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete expense" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit contribution/ })).toBeNull();
  });

  it("lets captain edit participant contribution and reloads detail and dashboard", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValue(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
    );
    expensesApiMock.getExpenseDetail
      .mockResolvedValueOnce(
        buildExpenseDetailResponse({
          id: "expense-food",
          participants: [
            buildExpenseDetailResponse().participants[0],
            buildExpenseDetailResponse().participants[1],
          ],
        }),
      )
      .mockResolvedValueOnce(
        buildExpenseDetailResponse({
          id: "expense-food",
          participants: [
            buildExpenseDetailResponse().participants[0],
            buildExpenseDetailResponse().participants[1],
          ],
        }),
      );
    expensesApiMock.setExpenseContribution.mockResolvedValueOnce({
      id: "contribution-1",
      user: { id: "user-member", display_name: "Linh Tran", identify_tag: "@linh" },
      amount: "450000",
      updated_at: "2026-05-01T00:00:00Z",
    });

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    expect(await screen.findByText("Linh Tran")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Linh Tran" }));
    fireEvent.change(screen.getByLabelText("Amount Linh Tran contributed"), {
      target: { value: "1.500.000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save contribution for Linh Tran" }));

    await waitFor(() => {
      expect(expensesApiMock.setExpenseContribution).toHaveBeenCalledWith(
        "trip-1",
        "expense-food",
        "user-member",
        { amount: "1500000", expected_updated_at: "2026-05-01T12:00:00Z" },
      );
    });
    await waitFor(() => {
      expect(expensesApiMock.getExpenseDetail).toHaveBeenCalledTimes(2);
    });
  });

  it("does not reload stale contribution detail after selecting another expense", async () => {
    // Wide screens keep the ledger usable while the detail is open.
    mockWideScreen();
    const contributionSave = createDeferred<{
      id: string;
      user: { id: string; display_name: string; identify_tag: string };
      amount: string;
      updated_at: string;
    }>();
    const detailA = buildExpenseDetailResponse({
      id: "expense-food",
      title: "Dinner in Da Nang",
      participants: [
        buildExpenseDetailResponse().participants[0],
        buildExpenseDetailResponse().participants[1],
      ],
    });
    const detailB = buildExpenseDetailResponse({
      id: "expense-van",
      title: "Airport van",
      participants: [
        {
          user_id: "user-b",
          display_name: "B Participant",
          identify_tag: "@b",
          share_amount: "100000",
          contributed_amount: "100000",
          balance: "0",
        },
      ],
    });

    expensesApiMock.getExpensesDashboard.mockResolvedValue(
      buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        expenses: [
          buildExpenseListItem({ id: "expense-food", title: "Dinner in Da Nang" }),
          buildExpenseListItem({ id: "expense-van", title: "Airport van" }),
        ],
      }),
    );
    expensesApiMock.getExpenseDetail.mockImplementation((_tripId, expenseId) => {
      if (expenseId === "expense-van") return Promise.resolve(detailB);
      return Promise.resolve(detailA);
    });
    expensesApiMock.setExpenseContribution.mockReturnValueOnce(contributionSave.promise);

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    expect(await screen.findByText("Linh Tran")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Linh Tran" }));
    fireEvent.change(screen.getByLabelText("Amount Linh Tran contributed"), {
      target: { value: "1.500.000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save contribution for Linh Tran" }));

    await waitFor(() => {
      expect(expensesApiMock.setExpenseContribution).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: /Open Airport van/i }));

    expect(await screen.findByText("B Participant")).not.toBeNull();

    await act(async () => {
      contributionSave.resolve({
        id: "contribution-1",
        user: { id: "user-member", display_name: "Linh Tran", identify_tag: "@linh" },
        amount: "1500000",
        updated_at: "2026-05-01T00:00:00Z",
      });
      await contributionSave.promise;
    });

    await waitFor(() => {
      expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(2);
    });

    expect(
      expensesApiMock.getExpenseDetail.mock.calls.filter((call) => call[1] === "expense-food"),
    ).toHaveLength(1);
    expect(screen.getByText("B Participant")).not.toBeNull();
  });

  it("keeps the detail drawer fixed across viewport changes and closes from the drawer control", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        expenses: [
          buildExpenseListItem({ id: "expense-food", title: "Dinner in Da Nang" }),
          buildExpenseListItem({ id: "expense-van", title: "Airport van" }),
        ],
      }),
    );
    expensesApiMock.getExpenseDetail.mockResolvedValue(
      buildExpenseDetailResponse({ id: "expense-van", title: "Airport van" }),
    );

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Open Airport van/i }));

    const drawer = await screen.findByRole("dialog", { name: "Details for Airport van" });
    expect(drawer.className).toContain("fixed");
    expect(drawer.className).toContain("right-0");
    expect(drawer.className).toContain("top-0");

    fireEvent.click(screen.getByRole("button", { name: "Close expense details" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Details for Airport van" })).toBeNull();
    });
  });

  it("blocks removing a contributor and clears the warning when restored", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
    );
    render(<ExpensesTab />);
    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit expense" }));
    const participant = screen.getByRole("checkbox", { name: /Linh Tran/ });
    fireEvent.click(participant);
    expect(screen.getByRole("alert")).toHaveTextContent("Keep Linh Tran in the split");
    expect(screen.getByRole("button", { name: "Save expense" })).toBeDisabled();
    fireEvent.click(participant);
    expect(screen.getByRole("button", { name: "Save expense" })).toBeEnabled();
    expect(expensesApiMock.updateExpense).not.toHaveBeenCalled();
  });

  it("lets captain edit an unlocked expense from the detail panel", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
    ).mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        expenses: [
          buildExpenseListItem({
            id: "expense-food",
            title: "Updated dinner",
            total_amount: "1500000",
          }),
        ],
      }),
    );
    expensesApiMock.getExpenseDetail.mockResolvedValue(
      buildExpenseDetailResponse({ id: "expense-food" }),
    );
    expensesApiMock.updateExpense.mockResolvedValueOnce(
      buildExpenseDetailResponse({
        id: "expense-food",
        title: "Updated dinner",
        total_amount: "1500000",
      }),
    );

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    expect(await screen.findByText("Linh Tran")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit expense" }));
    fireEvent.change(screen.getByLabelText("Expense name"), {
      target: { value: "Updated dinner" },
    });
    fireEvent.change(screen.getByLabelText("Total amount"), {
      target: { value: "1.500.000" },
    });
    fireEvent.change(screen.getByLabelText("Collector"), {
      target: { value: "user-member" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save expense" }));

    await waitFor(() => {
      expect(expensesApiMock.updateExpense).toHaveBeenCalledWith("trip-1", "expense-food", {
        expected_updated_at: "2026-05-01T12:00:00Z",
        expected_participant_ids: ["user-collector", "user-member"],
        title: "Updated dinner",
        description: "Seafood dinner for the group",
        total_amount: "1500000",
        collector_id: "user-member",
      });
    });
    await waitFor(() => {
      expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(2);
    });
  });

  it("omits a departed unchanged collector when editing an expense", async () => {
    const departedCollector = {
      id: "user-departed",
      display_name: "Departed Collector",
      identify_tag: "@departed",
    };
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        expenses: [
          buildExpenseListItem({
            id: "expense-food",
            collector: departedCollector,
          }),
        ],
      }),
    ).mockResolvedValueOnce(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
    );
    expensesApiMock.getExpenseDetail.mockResolvedValue(
      buildExpenseDetailResponse({
        id: "expense-food",
        collector: departedCollector,
        participants: [buildExpenseParticipantContribution({
          user_id: departedCollector.id,
          display_name: departedCollector.display_name,
        })],
      }),
    );
    expensesApiMock.updateExpense.mockResolvedValueOnce(
      buildExpenseDetailResponse({
        id: "expense-food",
        title: "Updated dinner",
        collector: departedCollector,
      }),
    );

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    await waitFor(() => {
      expect(screen.getAllByText("Departed Collector").length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getByRole("button", { name: "Edit expense" }));
    expect(screen.getByRole("button", { name: "Add all active" })).toBeEnabled();
    expect(screen.getByRole("checkbox", { name: /Departed Collector/ })).toBeChecked();
    fireEvent.change(screen.getByLabelText("Expense name"), {
      target: { value: "Updated dinner" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save expense" }));

    await waitFor(() => {
      const payload = expensesApiMock.updateExpense.mock.calls[0]?.[2];
      expect(payload).toEqual({
        expected_updated_at: "2026-05-01T12:00:00Z",
        expected_participant_ids: ["user-departed"],
        title: "Updated dinner",
        description: "Seafood dinner for the group",
        total_amount: "1200000",
      });
      expect(payload).not.toHaveProperty("collector_id");
    });
  });

  it("lets captain delete an unlocked expense after confirmation", async () => {
    expensesApiMock.getExpensesDashboard
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
      )
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({
          permissions: { can_manage_expenses: true },
          expenses: [],
        }),
      );
    expensesApiMock.getExpenseDetail.mockResolvedValue(
      buildExpenseDetailResponse({ id: "expense-food" }),
    );
    expensesApiMock.deleteExpense.mockResolvedValueOnce(undefined);

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    expect(await screen.findByText("Linh Tran")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete expense" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    await waitFor(() => {
      expect(expensesApiMock.deleteExpense).toHaveBeenCalledWith("trip-1", "expense-food", "2026-05-01T12:00:00Z");
    });
    await waitFor(() => {
      expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(2);
    });
  });

  it("treats a 404 from delete as authoritative success without surfacing an error", async () => {
    expensesApiMock.getExpensesDashboard
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
      )
      .mockResolvedValueOnce(
        buildExpenseDashboardResponse({
          permissions: { can_manage_expenses: true },
          expenses: [],
        }),
      );
    expensesApiMock.getExpenseDetail.mockResolvedValue(
      buildExpenseDetailResponse({ id: "expense-food" }),
    );
    expensesApiMock.deleteExpense.mockRejectedValueOnce({
      response: {
        status: 404,
        data: { detail: "Expense not found.", error_code: "EXPENSE_NOT_FOUND" },
      },
    });

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    expect(await screen.findByText("Linh Tran")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete expense" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    await waitFor(() => {
      expect(expensesApiMock.deleteExpense).toHaveBeenCalledWith("trip-1", "expense-food", "2026-05-01T12:00:00Z");
    });
    await waitFor(() => {
      expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(2);
    });
    expect(
      screen.queryByText("Could not delete the expense. Try again later."),
    ).toBeNull();
  });

  it("keeps the expense and explains a stale delete conflict", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValue(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
    );
    expensesApiMock.getExpenseDetail.mockResolvedValue(
      buildExpenseDetailResponse({ id: "expense-food" }),
    );
    expensesApiMock.deleteExpense.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          detail: "This expense changed. Reload it and check the amounts.",
          error_code: "PARTICIPANT_CONFLICT",
        },
      },
    });

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    expect(await screen.findByText("Linh Tran")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete expense" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(
      await screen.findByText(/This expense changed\. Reload it and check the amounts\./),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
    expect(expensesApiMock.deleteExpense).toHaveBeenCalledWith("trip-1", "expense-food", "2026-05-01T12:00:00Z");
    expect(expensesApiMock.getExpensesDashboard).toHaveBeenCalledTimes(1);
  });

  it("normalizes comma-grouped contribution input and rejects VND decimal fractions", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValue(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
    );
    expensesApiMock.getExpenseDetail.mockResolvedValue(buildExpenseDetailResponse({ id: "expense-food" }));
    expensesApiMock.setExpenseContribution.mockResolvedValue({
      id: "contribution-1",
      user: { id: "user-member", display_name: "Linh Tran", identify_tag: "@linh" },
      amount: "1500000",
      updated_at: "2026-05-01T00:00:00Z",
    });

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    expect(await screen.findByText("Linh Tran")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit contribution for Linh Tran" }));
    fireEvent.change(screen.getByLabelText("Amount Linh Tran contributed"), {
      target: { value: "1,500,000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save contribution for Linh Tran" }));

    await waitFor(() => {
      expect(expensesApiMock.setExpenseContribution).toHaveBeenCalledWith(
        "trip-1",
        "expense-food",
        "user-member",
        { amount: "1500000", expected_updated_at: "2026-05-01T12:00:00Z" },
      );
    });

    fireEvent.click(await screen.findByRole("button", { name: "Edit contribution for Linh Tran" }));
    fireEvent.change(screen.getByLabelText("Amount Linh Tran contributed"), {
      target: { value: "1500000.50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save contribution for Linh Tran" }));

    expect(await screen.findByText("Enter a valid contribution amount.")).not.toBeNull();
    expect(expensesApiMock.setExpenseContribution).toHaveBeenCalledTimes(1);
  });

  it("does not render stale detail participants under another selected expense", async () => {
    // Wide screens keep the ledger usable while the detail is open.
    mockWideScreen();
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({
        permissions: { can_manage_expenses: true },
        expenses: [
          buildExpenseListItem({ id: "expense-food", title: "Dinner in Da Nang" }),
          buildExpenseListItem({ id: "expense-van", title: "Airport van" }),
        ],
      }),
    );
    expensesApiMock.getExpenseDetail
      .mockResolvedValueOnce(
        buildExpenseDetailResponse({
          id: "expense-food",
          participants: [
            {
              user_id: "user-stale",
              display_name: "Stale Participant",
              identify_tag: "@stale",
              share_amount: "100000",
              contributed_amount: "0",
              balance: "-100000",
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        buildExpenseDetailResponse({
          id: "expense-food",
          participants: [
            {
              user_id: "user-stale",
              display_name: "Stale Participant",
              identify_tag: "@stale",
              share_amount: "100000",
              contributed_amount: "0",
              balance: "-100000",
            },
          ],
        }),
      );

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    expect(await screen.findByText("Stale Participant")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Airport van/i }));

    await waitFor(() => {
      expect(screen.getAllByRole("heading", { name: "Details for Airport van" }).length).toBeGreaterThan(0);
    });
    await waitFor(() => {
      expect(screen.queryByText("Stale Participant")).toBeNull();
    });
    expect(screen.queryByRole("button", { name: /Edit contribution for Stale Participant/i })).toBeNull();
  });

  it("uses expense detail permissions for contribution editing", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
    );
    expensesApiMock.getExpenseDetail.mockResolvedValueOnce(
      buildExpenseDetailResponse({
        id: "expense-food",
        permissions: { can_manage_expenses: false },
      }),
    );

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    expect(await screen.findByText("Linh Tran")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Edit contribution/i })).toBeNull();
    expect(screen.queryByLabelText("Amount Linh Tran contributed")).toBeNull();
  });

  it("shows contribution rows as read-only for non-captain", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({ permissions: { can_manage_expenses: false } }),
    );
    expensesApiMock.getExpenseDetail.mockResolvedValueOnce(
      buildExpenseDetailResponse({ permissions: { can_manage_expenses: false } }),
    );

    render(<ExpensesTab />);

    fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
    expect(await screen.findByText("Linh Tran")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Edit contribution/i })).toBeNull();
    expect(screen.queryByLabelText("Amount Linh Tran contributed")).toBeNull();
  });

  it("renders the active settlement transfer checklist when present", async () => {
    expensesApiMock.getExpensesDashboard.mockResolvedValueOnce(
      buildExpenseDashboardResponse({ settlement: buildTripSettlement() }),
    );

    render(<ExpensesTab />);

    const transfers = await screen.findByRole("region", { name: "Settlement transfer list" });
    expect(within(transfers).getByRole("heading", { name: /Transfers/ })).not.toBeNull();
    expect(within(transfers).getByText("0 of 1 received")).not.toBeNull();
    expect(within(transfers).getByText("Recipient User")).not.toBeNull();
    expect(within(transfers).getByText("You")).not.toBeNull();
    expect(within(transfers).getByText("Not sent")).not.toBeNull();
    expect(screen.getByRole("button", { name: "I sent it" })).not.toBeNull();
  });

  it("docks the detail beside the page on wide screens and closes it with Escape", async () => {
    mockWideScreen();
    expensesApiMock.getExpensesDashboard.mockResolvedValue(
      buildExpenseDashboardResponse({
        expenses: [
          buildExpenseListItem(),
          buildExpenseListItem({ id: "expense-van", title: "Airport van" }),
        ],
      }),
    );
    expensesApiMock.getExpenseDetail.mockImplementation(async (_trip: string, id: string) =>
      buildExpenseDetailResponse(id === "expense-van" ? { id, title: "Airport van" } : {}),
    );

    render(<ExpensesTab />);

    const row = await screen.findByRole("button", { name: "Open Dinner in Da Nang" });
    fireEvent.click(row);
    const dock = await screen.findByRole("region", { name: "Details for Dinner in Da Nang" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(dock).getAllByText("Difference").length).toBeGreaterThan(0);
    expect(within(dock).getAllByText(/^-300\.000\s*₫$/)).toHaveLength(2);
    expect(within(dock).queryByText(/Still owes|Overpaid/)).toBeNull();

    // The ledger stays usable: another row swaps the content in place.
    fireEvent.click(screen.getByRole("button", { name: "Open Airport van" }));
    expect(await screen.findByRole("region", { name: "Details for Airport van" })).not.toBeNull();

    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Details for Airport van" })).toBeNull();
    });
  });

  describe("unsaved drafts", () => {
    const visit = (shown: boolean) => (
      <TripTabDataProvider><TripDraftsProvider>{shown && <ExpensesTab />}</TripDraftsProvider></TripTabDataProvider>
    );
    const dialog = () => screen.queryByRole("dialog", { name: /(Add|Edit) expense/ });

    beforeEach(() => {
      expensesApiMock.getExpensesDashboard.mockResolvedValue(
        buildExpenseDashboardResponse({ permissions: { can_manage_expenses: true } }),
      );
      expensesApiMock.getExpenseDetail.mockResolvedValue(buildExpenseDetailResponse({ id: "expense-food" }));
    });

    it("keeps a new expense and each edit apart through Escape and a lookup", async () => {
      const view = renderUI(visit(true));
      fireEvent.click((await screen.findAllByRole("button", { name: "Add expense" }))[0]);
      fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Taxi" } });
      fireEvent.change(screen.getByLabelText("Total amount"), { target: { value: "40000" } });
      fireEvent.keyDown(screen.getByLabelText("Expense name"), { key: "Escape" });
      await waitFor(() => expect(dialog()).toBeNull());

      view.rerender(visit(false));
      navigationMock.currentSearchParams = "";
      view.rerender(visit(true));
      fireEvent.click(await screen.findByRole("button", { name: "Resume expense" }));
      expect(screen.getByLabelText("Expense name")).toHaveValue("Taxi");
      expect(screen.getByLabelText("Total amount")).toHaveValue("40000");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(await screen.findByRole("button", { name: "Keep Editing" }));
      fireEvent.keyDown(screen.getByLabelText("Expense name"), { key: "Escape" });
      await waitFor(() => expect(dialog()).toBeNull());

      // A recorded expense edit starts from that expense, not the new draft.
      fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
      fireEvent.click(await screen.findByRole("button", { name: "Edit expense" }));
      expect(screen.getByLabelText("Expense name")).toHaveValue("Dinner in Da Nang");
      fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Late dinner" } });
      fireEvent.click(within(screen.getByRole("dialog", { name: "Edit expense" })).getByRole("button", { name: "Close dialog" }));
      fireEvent.click(await screen.findByRole("button", { name: "Resume expense edit" }));
      expect(screen.getByLabelText("Expense name")).toHaveValue("Late dinner");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
      expect(await screen.findByRole("button", { name: "Edit expense" })).toBeVisible();
      expect(screen.getAllByRole("button", { name: "Resume expense", hidden: true })[0]).toBeVisible();
      expect(expensesApiMock.createExpense).not.toHaveBeenCalled();
      expect(expensesApiMock.updateExpense).not.toHaveBeenCalled();
    });

    it("blocks saving a resumed edit after someone else changed the expense", async () => {
      const view = renderUI(visit(true));
      fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
      fireEvent.click(await screen.findByRole("button", { name: "Edit expense" }));
      fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Late dinner" } });
      fireEvent.keyDown(screen.getByLabelText("Expense name"), { key: "Escape" });
      await waitFor(() => expect(dialog()).toBeNull());

      // The list row is still the old version. Only the detail read is newer.
      expensesApiMock.getExpenseDetail.mockResolvedValue(buildExpenseDetailResponse({
        id: "expense-food", updated_at: "2026-05-02T08:00:00Z",
      }));
      view.rerender(visit(false));
      view.rerender(visit(true));
      fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
      fireEvent.click(await screen.findByRole("button", { name: "Resume expense edit" }));
      expect(screen.getByLabelText("Expense name")).toHaveValue("Late dinner");
      expect(await screen.findByText(/This expense changed/)).toBeVisible();
      expect(screen.getByRole("button", { name: "Save expense" })).toBeDisabled();
    });

    it("discards only the open form from a failed refresh and keeps closed drafts", async () => {
      renderUI(visit(true));
      fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
      fireEvent.click(await screen.findByRole("button", { name: "Edit expense" }));
      fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Late dinner" } });
      fireEvent.keyDown(screen.getByLabelText("Expense name"), { key: "Escape" });
      await waitFor(() => expect(dialog()).toBeNull());
      fireEvent.click(screen.getByRole("button", { name: "Close expense details" }));
      fireEvent.click((await screen.findAllByRole("button", { name: "Add expense" }))[0]);
      fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Taxi" } });

      expensesApiMock.getExpensesDashboard.mockRejectedValueOnce({ response: { status: 503 } });
      fireEvent.click(screen.getByRole("button", { name: "Refresh proposals", hidden: true }));
      fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
      await waitFor(() => expect(dialog()).toBeNull());
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
      expect((await screen.findAllByRole("button", { name: "Add expense" }))[0]).toBeVisible();
      fireEvent.click(await screen.findByRole("button", { name: /Dinner in Da Nang/i }));
      expect(await screen.findByRole("button", { name: "Resume expense edit" })).toBeVisible();
    });

    it("clears the new expense draft once it is saved", async () => {
      expensesApiMock.createExpense.mockRejectedValueOnce(new Error("Network Error")).mockResolvedValueOnce({
        id: "expense-created", title: "Taxi", description: "", total_amount: "40000", currency_code: "VND",
        locked_at: null, created_at: "2026-05-01T00:00:00Z",
      });
      renderUI(visit(true));
      fireEvent.click((await screen.findAllByRole("button", { name: "Add expense" }))[0]);
      fireEvent.change(screen.getByLabelText("Expense name"), { target: { value: "Taxi" } });
      fireEvent.change(screen.getByLabelText("Total amount"), { target: { value: "40000" } });
      fireEvent.click(screen.getByRole("button", { name: "Create expense" }));
      await waitFor(() => expect(expensesApiMock.createExpense).toHaveBeenCalledTimes(1));
      fireEvent.keyDown(screen.getByLabelText("Expense name"), { key: "Escape" });
      fireEvent.click(await screen.findByRole("button", { name: "Resume expense" }));
      fireEvent.click(screen.getByRole("button", { name: "Create expense" }));
      await waitFor(() => expect(dialog()).toBeNull());
      const [first, retry] = expensesApiMock.createExpense.mock.calls.map(([, payload]) => payload);
      expect(retry).toEqual(first);
      fireEvent.click((await screen.findAllByRole("button", { name: "Add expense" }))[0]);
      expect(screen.getByLabelText("Expense name")).toHaveValue("");
    });
  });
});
